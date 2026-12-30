/* Fold Desk 0.4 — Windows WebView2 Desktop Workbench Controller
 * Strictly driven by native WebView2 host state messages; zero mock data,
 * zero remote requests, zero credential/secret logging.
 */
(function () {
  'use strict';

  var VALID_STATUSES = {
    starting: true,
    ready: true,
    paused: true,
    error: true,
    connected: true,
    connecting: true,
    releasing: true,
  };

  var STATUS_META = {
    starting: {
      label: '启动中',
      tone: 'sapphire',
      sidebarSub: '正在初始化本机直连服务',
      pcDesc: 'Fold Desk 正在启动并准备直连通道，请稍候。',
      settingsDesc: '本机服务正在启动，完成后即可接收已配对手机的连接。',
    },
    ready: {
      label: '等待连接',
      tone: 'emerald',
      sidebarSub: '服务运行正常 · 等待手机直连',
      pcDesc: '本机服务已就绪，已配对手机下次打开 Fold Desk 将自动尝试直连。',
      settingsDesc: '本机服务正在运行，等待已配对手机建立直连。',
    },
    connected: {
      label: '已连接',
      tone: 'emerald-live',
      sidebarSub: '手机正在直连控制本机',
      pcDesc: '已与配对手机建立点对点直连，可随时暂停服务中断连接。',
      settingsDesc: '当前有已配对手机正在远控这台电脑，可随时暂停或退出。',
    },
    connecting: {
      label: '正在连接',
      tone: 'sapphire',
      sidebarSub: '正在与已配对手机建立直连',
      pcDesc: '正在核对已配对手机的画面与控制通道。',
      settingsDesc: '正在建立点对点直连，连接就绪后手机会显示桌面。',
    },
    releasing: {
      label: '正在释放连接',
      tone: 'sapphire',
      sidebarSub: '正在释放画面与控制通道',
      pcDesc: '上一次会话正在收尾，释放完成后会接收新连接。',
      settingsDesc: '正在关闭上一次会话。保持窗口打开即可等待新连接。',
    },
    paused: {
      label: '已暂停',
      tone: 'champagne',
      sidebarSub: '已停止接收新的远程连接',
      pcDesc: '本机服务已暂停，手机暂时无法连接；点击“恢复服务”即可重新上线。',
      settingsDesc: '服务当前处于暂停状态，恢复后手机可重新自动连接。',
    },
    error: {
      label: '服务异常',
      tone: 'rose',
      sidebarSub: '请查看上方提示或尝试恢复',
      pcDesc: '本机服务遇到异常，请查看顶部错误提示或检查网络与网卡设置。',
      settingsDesc: '本机服务报告异常，可尝试恢复服务或在下方重新配置网络接口。',
    },
  };

  var VALID_DISCOVERY_STATUSES = {
    off: true,
    unpaired: true,
    connecting: true,
    ready: true,
    unavailable: true,
  };

  var DISCOVERY_META = {
    off: {
      label: '已关闭',
      tone: 'neutral',
      desc: '当前未启用外网直连协助；同一局域网下仍可直接连接，或使用下方手工公网入口。',
    },
    unpaired: {
      label: '待首次配对',
      tone: 'champagne',
      desc: '开关已开启，但尚未配对手机；请先在家用手机扫描电脑二维码完成首次配对。',
    },
    connecting: {
      label: '连接信令中',
      tone: 'sapphire',
      desc: '正在连接可选公共信令服务以注册直连协助，完成后将更新为信令就绪。',
    },
    ready: {
      label: '信令就绪',
      tone: 'emerald',
      desc: '公共信令已就绪，可协助已配对手机建立直连；仅代表信令服务可达，不代表当前已远控或外网连通已验证。',
    },
    unavailable: {
      label: '信令暂不可用',
      tone: 'rose',
      desc: '当前无法连接公共信令服务，不影响同一局域网直连或已配置的手工公网入口。',
    },
  };

  var DRAG_FALLBACK_THRESHOLD = 5;
  var PNG_DATA_URL_RE = /^data:image\/png;base64,[A-Za-z0-9+/=\r\n]+$/i;

  // -------------------------------------------------------------------------
  // Application State (hydrated exclusively from native 'state' messages)
  // -------------------------------------------------------------------------

  var hasState = false;
  var currentView = 'devices';
  var revokeConfirmOpen = false;
  var pendingRevokeFocusReturn = false;
  var manualInfoOpen = false;
  var networkDirty = false;
  var qrSpanMs = 0;
  var lastQrKey = '';
  var qrTickerId = 0;
  var toastTimerId = 0;

  var state = {
    name: '',
    status: 'starting',
    paired: false,
    deviceName: '',
    hasCustomChrome: false,
    maximized: false,
    nativeDrag: true,
    autoStart: false,
    lan: '',
    companionLan: '',
    wan: '',
    hasPublicEndpoint: false,
    publicEndpoint: '',
    hasDiscovery: false,
    discoveryEnabled: false,
    discoveryStatus: 'off',
    address: '',
    interfaces: [],
    microphone: false,
    qr: '',
    qrMode: '',
    expiresAt: 0,
    fingerprint: '',
    code: '',
    error: '',
  };

  var pending = {
    file:false,
    qr: false,
    service: false,
    revoke: false,
    autoStart: false,
    discovery: false,
    network: false,
  };

  var fallbackDrag = null;

  var pendingTimers = {};

  // -------------------------------------------------------------------------
  // DOM References
  // -------------------------------------------------------------------------

  var appEl = document.getElementById('app');
  var windowChromeEl = document.getElementById('window-chrome');
  var chromeContextLabelEl = document.getElementById('chrome-context-label');
  var winMinBtn = document.getElementById('win-min-btn');
  var winMaxBtn = document.getElementById('win-max-btn');
  var winMaxIcoEl = document.getElementById('win-max-ico');
  var winRestoreIcoEl = document.getElementById('win-restore-ico');
  var winCloseBtn = document.getElementById('win-close-btn');

  var navDevicesBtn = document.getElementById('nav-devices');
  var navSettingsBtn = document.getElementById('nav-settings');
  var navDeviceCountEl = document.getElementById('nav-device-count');
  var navDirtyDotEl = document.getElementById('nav-dirty-dot');

  var sidebarStatusDotEl = document.getElementById('sidebar-status-dot');
  var sidebarStatusTextEl = document.getElementById('sidebar-status-text');
  var sidebarStatusSubEl = document.getElementById('sidebar-status-sub');
  var sidebarToggleServiceBtn = document.getElementById('sidebar-toggle-service-btn');
  var sidebarQuitBtn = document.getElementById('sidebar-quit-btn');

  var errorBannerEl = document.getElementById('error-banner');
  var errorBannerTextEl = document.getElementById('error-banner-text');

  var viewDevicesEl = document.getElementById('view-devices');
  var devicesHeadingEl = document.getElementById('devices-heading');
  var viewSettingsEl = document.getElementById('view-settings');
  var mainStageEl = document.getElementById('main-stage');

  var bootCardEl = document.getElementById('boot-card');
  var devicesContentEl = document.getElementById('devices-content');

  var pairBannerEl = document.getElementById('pair-banner');
  var pairBannerDescEl = document.getElementById('pair-banner-desc');
  var bannerShowQrBtn = document.getElementById('banner-show-qr-btn');
  var bannerQrHintEl = document.getElementById('banner-qr-hint');

  var liveBannerEl = document.getElementById('live-banner');
  var liveBannerTitleEl = document.getElementById('live-banner-title');
  var liveSendFile = document.getElementById('live-send-file-btn');

  var qrCardEl = document.getElementById('qr-card');
  var qrKickerEl = document.getElementById('qr-kicker');
  var qrTitleEl = document.getElementById('qr-title');
  var qrStep1El = document.getElementById('qr-step-1');
  var qrStep2El = document.getElementById('qr-step-2');
  var qrPrivacyNoteEl = document.getElementById('qr-privacy-note');
  var qrImageEl = document.getElementById('qr-image');
  var qrExpiredMaskEl = document.getElementById('qr-expired-mask');
  var qrMaskRefreshBtn = document.getElementById('qr-mask-refresh-btn');
  var qrCountdownPillEl = document.getElementById('qr-countdown-pill');
  var qrTtlBarWrapEl = document.getElementById('qr-ttl-bar-wrap');
  var qrTtlFillEl = document.getElementById('qr-ttl-fill');
  var qrRefreshBtn = document.getElementById('qr-refresh-btn');
  var qrHideBtn = document.getElementById('qr-hide-btn');
  var qrManualWrapEl = document.getElementById('qr-manual-wrap');
  var qrManualToggleBtn = document.getElementById('qr-manual-toggle');
  var qrManualToggleTextEl = document.getElementById('qr-manual-toggle-text');
  var qrManualToggleSubEl = document.getElementById('qr-manual-toggle-sub');
  var qrManualPanelEl = document.getElementById('qr-manual-panel');
  var manualSecurityNoteEl = document.getElementById('manual-security-note');
  var manualRowLanEl = document.getElementById('manual-row-lan');
  var manualCopyLanBtn = document.getElementById('manual-copy-lan-btn');
  var manualValLanEl = document.getElementById('manual-val-lan');
  var manualRowWanEl = document.getElementById('manual-row-wan');
  var manualValWanEl = document.getElementById('manual-val-wan');
  var manualRowFpEl = document.getElementById('manual-row-fp');
  var manualValFpEl = document.getElementById('manual-val-fp');
  var manualRowCodeEl = document.getElementById('manual-row-code');
  var manualValCodeEl = document.getElementById('manual-val-code');
  var manualEmptyNoteEl = document.getElementById('manual-empty-note');

  var pcNameEl = document.getElementById('pc-name');
  var pcMicChipEl = document.getElementById('pc-mic-chip');
  var pcMicTextEl = document.getElementById('pc-mic-text');
  var pcMicHelpBtn = document.getElementById('pc-mic-help-btn');
  var pcAutostartChipEl = document.getElementById('pc-autostart-chip');
  var pcAutostartTextEl = document.getElementById('pc-autostart-text');
  var pcLanDualChipEl = document.getElementById('pc-lan-dual-chip');
  var pcLanValueEl = document.getElementById('pc-lan-value');
  var pcCopyLanBtn = document.getElementById('pc-copy-lan-btn');
  var pcNetworkBtn = document.getElementById('pc-network-btn');

  var phoneGroupEl = document.getElementById('phone-group');
  var phoneGroupCountEl = document.getElementById('phone-group-count');
  var phonePairedCardEl = document.getElementById('phone-paired-card');
  var phoneIconTileEl = document.getElementById('phone-icon-tile');
  var phoneNameEl = document.getElementById('phone-name');
  var phoneStatusPillEl = document.getElementById('phone-status-pill');
  var phoneStatusTextEl = document.getElementById('phone-status-text');
  var phoneDescEl = document.getElementById('phone-desc');
  var phoneRouteQrBtn = document.getElementById('phone-route-qr-btn');
  var phoneRevokeBtn = document.getElementById('phone-revoke-btn');
  var revokeConfirmEl = document.getElementById('revoke-confirm');
  var revokeConfirmTitleEl = document.getElementById('revoke-confirm-title');
  var revokeCancelBtn = document.getElementById('revoke-cancel-btn');
  var revokeConfirmBtn = document.getElementById('revoke-confirm-btn');

  // Settings View DOM
  var settingsStatusPillEl = document.getElementById('settings-status-pill');
  var settingsStatusTextEl = document.getElementById('settings-status-text');
  var readerSwitch = document.getElementById('reader-switch');
  readerSwitch.addEventListener('click',function(){
    if(!readerSwitch.disabled)postAction({action:'reader',enabled:!state.readerAllowed});
  });
  var autostartSwitchBtn = document.getElementById('autostart-switch');
  var settingsServiceDescEl = document.getElementById('settings-service-desc');

  var discoveryCardEl = document.getElementById('discovery-card');
  var discoveryStatusPillEl = document.getElementById('discovery-status-pill');
  var discoveryStatusTextEl = document.getElementById('discovery-status-text');
  var discoverySwitchBtn = document.getElementById('discovery-switch');
  var discoveryStatusDescEl = document.getElementById('discovery-status-desc');
  var discoverySyncNoteEl = document.getElementById('discovery-sync-note');

  var netDirtyBadgeEl = document.getElementById('net-dirty-badge');
  var netActiveSummaryEl = document.getElementById('net-active-summary');
  var netCopyLanBtn = document.getElementById('net-copy-lan-btn');
  var netCopyV6Btn = document.getElementById('net-copy-v6-btn');
  var netLanValueEl = document.getElementById('net-lan-value');
  var netLanSubEl = document.getElementById('net-lan-sub');
  var netWanSourceBadgeEl = document.getElementById('net-wan-source-badge');
  var netWanValueEl = document.getElementById('net-wan-value');
  var netWanSubEl = document.getElementById('net-wan-sub');
  var networkFormEl = document.getElementById('network-form');
  var netInterfaceSelectEl = document.getElementById('net-interface');
  var netWanInputEl = document.getElementById('net-wan');
  var netErrorEl = document.getElementById('net-error');
  var netSaveBtn = document.getElementById('net-save-btn');
  var netResetBtn = document.getElementById('net-reset-btn');

  var toastEl = document.getElementById('toast');
  var srLiveEl = document.getElementById('sr-live');

  // -------------------------------------------------------------------------
  // WebView2 Bridge Utilities
  // -------------------------------------------------------------------------

  function getWebViewBridge() {
    if (window.chrome && window.chrome.webview) {
      return window.chrome.webview;
    }
    return null;
  }

  function postAction(payload) {
    var bridge = getWebViewBridge();
    if (!bridge || typeof bridge.postMessage !== 'function') {
      return false;
    }
    try {
      bridge.postMessage(payload);
      return true;
    } catch (_err) {
      return false;
    }
  }

  function setPending(key, active) {
    if (pendingTimers[key]) {
      window.clearTimeout(pendingTimers[key]);
      pendingTimers[key] = 0;
    }
    pending[key] = Boolean(active);
    if (active) {
      // Release optimistic busy state safely if host does not emit an immediate state
      pendingTimers[key] = window.setTimeout(function () {
        pending[key] = false;
        pendingTimers[key] = 0;
        render();
      }, 4500);
    }
  }

  function clearAllPending() {
    var keys = Object.keys(pending);
    for (var i = 0; i < keys.length; i++) {
      setPending(keys[i], false);
    }
  }

  // -------------------------------------------------------------------------
  // Formatting, Validation & Feedback Helpers
  // -------------------------------------------------------------------------

  function announce(text) {
    if (!text) return;
    srLiveEl.textContent = '';
    window.requestAnimationFrame(function () {
      srLiveEl.textContent = text;
    });
  }

  function showToast(message, isError) {
    if (!message) return;
    window.clearTimeout(toastTimerId);
    toastEl.textContent = message;
    toastEl.setAttribute('data-error', isError ? 'true' : 'false');
    toastEl.hidden = false;
    toastTimerId = window.setTimeout(function () {
      toastEl.hidden = true;
      toastEl.textContent = '';
      toastEl.removeAttribute('data-error');
    }, 3000);
  }

  function sameEndpointUrl(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    try {
      return new URL(a).origin === new URL(b).origin;
    } catch (_err) {
      return false;
    }
  }

  function isValidPngDataUrl(value) {
    if (typeof value !== 'string') return false;
    var trimmed = value.trim();
    return trimmed.length > 32 && PNG_DATA_URL_RE.test(trimmed);
  }

  function formatCountdown(msRemaining) {
    var totalSeconds = Math.max(0, Math.ceil(msRemaining / 1000));
    var mins = Math.floor(totalSeconds / 60);
    var secs = totalSeconds % 60;
    var mStr = mins < 10 ? '0' + mins : String(mins);
    var sStr = secs < 10 ? '0' + secs : String(secs);
    return mStr + ':' + sStr;
  }

  function validateWanInput(raw) {
    var value = String(raw || '').trim();
    if (!value) {
      return { ok: true, value: '' };
    }
    if (/\s/.test(value)) {
      return { ok: false, message: '公网入口不能包含空格，请检查后重试。' };
    }
    if (value.indexOf('\\') !== -1) {
      return { ok: false, message: '公网入口不能包含反斜杠，请使用标准 HTTPS 地址。' };
    }
    if (!/^https:\/\//i.test(value)) {
      return {
        ok: false,
        message: '公网入口仅支持 HTTPS 协议（须以 https:// 开头，不接受明文 HTTP）。',
      };
    }
    if (value.indexOf('@') !== -1) {
      return {
        ok: false,
        message: '公网入口中请勿包含用户名或密码凭据。',
      };
    }
    if (value.indexOf('?') !== -1 || value.indexOf('#') !== -1) {
      return {
        ok: false,
        message: '公网入口请勿包含查询参数或片段，仅填写协议、主机与可选端口。',
      };
    }

    var remainder = value.slice(8);
    // Allow at most one trailing root slash, reject non-root paths or extra slashes
    var authority = remainder.charAt(remainder.length - 1) === '/'
      ? remainder.slice(0, -1)
      : remainder;
    if (!authority || authority.indexOf('/') !== -1) {
      return {
        ok: false,
        message: '公网入口不支持非根路径，请仅填写协议、主机与可选端口（可带单个末尾斜杠）。',
      };
    }

    var parsed;
    try {
      parsed = new URL(value);
    } catch (_err) {
      return {
        ok: false,
        message: '公网入口格式无效，请输入 https://域名[:端口]、https://IPv4[:端口] 或 https://[IPv6][:端口]。',
      };
    }
    if (parsed.protocol !== 'https:' || !parsed.hostname) {
      return {
        ok: false,
        message: '公网入口仅支持 HTTPS 协议并需包含有效主机名。',
      };
    }
    if (parsed.username || parsed.password) {
      return {
        ok: false,
        message: '公网入口中请勿包含用户名或密码凭据。',
      };
    }
    if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
      return {
        ok: false,
        message: '公网入口仅支持根地址，请勿包含路径、查询参数或片段。',
      };
    }

    var isBracketedIpv6 = parsed.hostname.charAt(0) === '[' && parsed.hostname.charAt(parsed.hostname.length - 1) === ']';
    if (isBracketedIpv6) {
      var ipv6Match = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(authority);
      if (!ipv6Match) {
        return {
          ok: false,
          message: 'IPv6 公网入口须使用 https://[IPv6] 或 https://[IPv6]:端口 格式。',
        };
      }
      if (ipv6Match[2] !== undefined) {
        var ipv6Port = Number(ipv6Match[2]);
        if (!Number.isInteger(ipv6Port) || ipv6Port < 1 || ipv6Port > 65535) {
          return {
            ok: false,
            message: 'IPv6 公网入口端口无效，请填写 1–65535 范围内的端口号。',
          };
        }
      }
      return { ok: true, value: parsed.origin };
    }

    if (parsed.hostname.indexOf(':') !== -1) {
      return {
        ok: false,
        message: 'IPv6 公网入口须使用方括号（例如 https://[2001:db8::25] 或 https://[2001:db8::25]:47989）。',
      };
    }

    var portColon = authority.lastIndexOf(':');
    if (portColon !== -1) {
      var portStr = authority.slice(portColon + 1);
      var portNum = Number(portStr);
      if (!/^\d{1,5}$/.test(portStr) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return {
          ok: false,
          message: '端口号无效，请填写 1–65535 范围内的端口。',
        };
      }
    }

    return { ok: true, value: parsed.origin };
  }

  function getPhoneDisplayName() {
    var raw = typeof state.deviceName === 'string' ? state.deviceName.trim() : '';
    return raw || '已配对手机';
  }

  function getPcDisplayName() {
    var raw = typeof state.name === 'string' ? state.name.trim() : '';
    return raw || '本机电脑';
  }

  function isRouteQrActive() {
    return hasState && state.paired && state.status === 'ready' && state.qrMode === 'route' && Boolean(state.qr);
  }

  function canRequestQr() {
    return hasState && !state.paired && state.status === 'ready';
  }

  function canRequestRouteQr() {
    return hasState && state.paired && state.status === 'ready' && Boolean(state.lan);
  }

  function isQrDisplayable() {
    return (canRequestQr() || isRouteQrActive()) && Boolean(state.qr);
  }

  function isQrExpired() {
    return Boolean(state.expiresAt && Date.now() >= state.expiresAt);
  }

  function canShowManualInfo() {
    return isQrDisplayable() && !isQrExpired();
  }

  function clearAndCollapseManualInfo(purgeMemory) {
    manualInfoOpen = false;
    manualValLanEl.textContent = '';
    manualValWanEl.textContent = '';
    manualValFpEl.textContent = '';
    manualValCodeEl.textContent = '';
    manualRowLanEl.hidden = true;
    manualRowWanEl.hidden = true;
    manualRowFpEl.hidden = true;
    manualRowCodeEl.hidden = true;
    manualEmptyNoteEl.hidden = true;
    qrManualPanelEl.hidden = true;
    qrManualToggleBtn.setAttribute('aria-expanded', 'false');
    if (purgeMemory) {
      state.fingerprint = '';
      state.code = '';
    }
  }

  function renderManualInfo() {
    var allowed = canShowManualInfo();
    qrManualWrapEl.hidden = !allowed;
    if (!allowed) {
      clearAndCollapseManualInfo(true);
      return;
    }
    if (!manualInfoOpen) {
      clearAndCollapseManualInfo(false);
      return;
    }

    qrManualToggleBtn.setAttribute('aria-expanded', 'true');
    qrManualPanelEl.hidden = false;

    var hasAny = false;
    if (state.lan) {
      manualValLanEl.textContent = state.lan;
      manualRowLanEl.hidden = false;
      hasAny = true;
    } else {
      manualValLanEl.textContent = '';
      manualRowLanEl.hidden = true;
    }

    var manualWanDisplay = state.hasPublicEndpoint ? state.publicEndpoint : state.wan;
    if (manualWanDisplay) {
      manualValWanEl.textContent = manualWanDisplay;
      manualRowWanEl.hidden = false;
      hasAny = true;
    } else {
      manualValWanEl.textContent = '';
      manualRowWanEl.hidden = true;
    }

    if (state.fingerprint) {
      manualValFpEl.textContent = state.fingerprint;
      manualRowFpEl.hidden = false;
      hasAny = true;
    } else {
      manualValFpEl.textContent = '';
      manualRowFpEl.hidden = true;
    }

    if (state.code && !isRouteQrActive()) {
      manualValCodeEl.textContent = state.code;
      manualRowCodeEl.hidden = false;
      hasAny = true;
    } else {
      manualValCodeEl.textContent = '';
      manualRowCodeEl.hidden = true;
    }

    manualSecurityNoteEl.textContent = isRouteQrActive()
      ? '仅供手机端“更换地址”手动输入或核对原电脑证书指纹使用；不包含一次性配对码。'
      : '仅供核对证书指纹或在手机手动输入使用；关闭、刷新、过期、完成配对或暂停服务时将自动清除并折叠。';

    manualEmptyNoteEl.hidden = hasAny;
  }

  function getQrDisabledReason() {
    if (!hasState) return '正在同步本机服务状态';
    if (state.paired) return '已配对一台手机，如需更换请先撤销当前手机授权';
    if (state.status === 'starting') return '服务启动完成后即可生成一次性二维码';
    if (state.status === 'paused') return '服务已暂停，请先恢复服务后再生成二维码';
    if (state.status === 'error') return '服务当前异常，请先排查或恢复服务后再生成二维码';
    if (state.status !== 'ready') return '服务就绪后方可生成一次性二维码';
    return '';
  }

  // -------------------------------------------------------------------------
  // State Normalization
  // -------------------------------------------------------------------------

  function normalizeInterfaces(list) {
    if (!Array.isArray(list)) return [];
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || typeof item !== 'object') continue;
      var addr = typeof item.address === 'string' ? item.address.trim() : '';
      if (!addr || seen[addr]) continue;
      seen[addr] = true;
      var label = typeof item.name === 'string' ? item.name.trim() : '';
      out.push({ name: label, address: addr });
    }
    return out;
  }

  function applyStateMessage(raw) {
    var nextStatus = typeof raw.status === 'string' && VALID_STATUSES[raw.status]
      ? raw.status
      : 'error';
    var nextQr = isValidPngDataUrl(raw.qr) ? raw.qr.trim() : '';
    var nextExpiresAt = typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) && raw.expiresAt > 0
      ? raw.expiresAt
      : 0;

    var nextFp = typeof raw.fingerprint === 'string' ? raw.fingerprint.trim().toLowerCase() : '';
    var nextCode = typeof raw.code === 'string' ? raw.code.trim() : '';

    var hasPubField = Object.prototype.hasOwnProperty.call(raw, 'publicEndpoint');
    var hasCustomChromeField =
      typeof raw.maximized === 'boolean' || typeof raw.nativeDrag === 'boolean';
    var hasDiscoveryField =
      Object.prototype.hasOwnProperty.call(raw, 'discoveryEnabled') ||
      Object.prototype.hasOwnProperty.call(raw, 'discoveryStatus');
    var nextPaired = Boolean(raw.paired);
    var nextDiscoveryEnabled = Boolean(raw.discoveryEnabled);
    var rawDiscoveryStatus = typeof raw.discoveryStatus === 'string'
      ? raw.discoveryStatus.trim()
      : '';
    var nextDiscoveryStatus = VALID_DISCOVERY_STATUSES[rawDiscoveryStatus]
      ? rawDiscoveryStatus
      : nextDiscoveryEnabled
        ? (nextPaired ? 'connecting' : 'unpaired')
        : 'off';

    var previous = state;
    state = {
      name: typeof raw.name === 'string' ? raw.name.trim() : '',
      status: nextStatus,
      standby: nextStatus === 'connected' && raw.standby === true,
      standbyUntil: nextStatus === 'connected' && raw.standby === true &&
        Number.isSafeInteger(raw.standbyUntil) && raw.standbyUntil <= Date.now() + 1801000 ? raw.standbyUntil : 0,
      fileStage: typeof raw.fileStage === 'string' ? raw.fileStage : '',
      paired: nextPaired,
      deviceName: typeof raw.deviceName === 'string' ? raw.deviceName.trim() : '',
      hasCustomChrome: hasCustomChromeField,
      maximized: hasCustomChromeField ? Boolean(raw.maximized) : false,
      nativeDrag: hasCustomChromeField && typeof raw.nativeDrag === 'boolean' ? raw.nativeDrag : true,
      readerAllowed:raw.readerAllowed===true,reading:raw.reading===true && raw.standby===true,
      autoStart: Boolean(raw.autoStart),
      lan: typeof raw.lan === 'string' ? raw.lan.trim() : '',
      companionLan: typeof raw.companionLan === 'string' ? raw.companionLan.trim() : '',
      wan: typeof raw.wan === 'string' ? raw.wan.trim() : '',
      hasPublicEndpoint: hasPubField,
      publicEndpoint: hasPubField && typeof raw.publicEndpoint === 'string' ? raw.publicEndpoint.trim() : '',
      hasDiscovery: hasDiscoveryField,
      discoveryEnabled: hasDiscoveryField ? nextDiscoveryEnabled : false,
      discoveryStatus: hasDiscoveryField ? nextDiscoveryStatus : 'off',
      address: typeof raw.address === 'string' ? raw.address.trim() : '',
      interfaces: normalizeInterfaces(raw.interfaces),
      microphone: Boolean(raw.microphone),
      qr: nextQr,
      qrMode: typeof raw.qrMode === 'string' ? raw.qrMode.trim() : '',
      expiresAt: nextExpiresAt,
      fingerprint: nextFp,
      code: nextCode,
      error: typeof raw.error === 'string' ? raw.error.trim() : '',
    };

    // Idle host heartbeats need no DOM update. Always process acknowledgements and QR lifecycle.
    var sameNetwork = previous.interfaces.length === state.interfaces.length &&
      previous.interfaces.every(function (row, i) {
        var next = state.interfaces[i];
        return row.address === next.address && row.name === next.name;
      });
    if (hasState && !state.qr && !previous.qr && sameNetwork &&
        !Object.keys(pending).some(function (key) { return pending[key]; }) &&
        Object.keys(state).every(function (key) { return key === 'interfaces' || previous[key] === state[key]; })) return;
    var updateChoices = !hasState || !sameNetwork || previous.address !== state.address || pending.network;
    hasState = true;
    clearAllPending();

    if (!state.paired && revokeConfirmOpen) {
      revokeConfirmOpen = false;
    }

    // Track QR countdown span when a fresh QR, expiry, or pairing code arrives
    var qrKey = state.qr
      ? state.qr.length + '|' + state.qr.slice(-48) + '|' + state.expiresAt + '|' + state.code
      : '';
    if (qrKey && qrKey !== lastQrKey) {
      lastQrKey = qrKey;
      // Always reset manual pairing disclosure to collapsed on a fresh QR
      clearAndCollapseManualInfo(!canShowManualInfo());
      if (state.expiresAt > Date.now()) {
        qrSpanMs = Math.max(1000, state.expiresAt - Date.now());
      } else {
        qrSpanMs = 0;
      }
    } else if (!qrKey || !canShowManualInfo()) {
      if (!qrKey) {
        lastQrKey = '';
        qrSpanMs = 0;
      }
      clearAndCollapseManualInfo(true);
    }

    if (updateChoices) syncNetworkOptions();
    if (!networkDirty) {
      syncNetworkInputsFromState();
    } else {
      updateNetworkDirtyFlag();
    }

    manageQrTicker();
    render();
  }

  // -------------------------------------------------------------------------
  // Network Form Synchronization (Settings View Only)
  // -------------------------------------------------------------------------

  function syncNetworkOptions() {
    var currentValue = networkDirty ? netInterfaceSelectEl.value : state.address;
    var frag = document.createDocumentFragment();

    var autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = '自动选择最佳局域网网卡';
    frag.appendChild(autoOpt);

    var foundSelected = currentValue === '';
    for (var i = 0; i < state.interfaces.length; i++) {
      var iface = state.interfaces[i];
      var opt = document.createElement('option');
      opt.value = iface.address;
      opt.textContent = iface.name
        ? iface.name + ' (' + iface.address + ')'
        : iface.address;
      if (iface.address === currentValue) {
        foundSelected = true;
      }
      frag.appendChild(opt);
    }

    if (currentValue && !foundSelected) {
      var savedOpt = document.createElement('option');
      savedOpt.value = currentValue;
      savedOpt.textContent = currentValue + '（已保存，当前未检测到）';
      frag.appendChild(savedOpt);
    }

    while (netInterfaceSelectEl.firstChild) {
      netInterfaceSelectEl.removeChild(netInterfaceSelectEl.firstChild);
    }
    netInterfaceSelectEl.appendChild(frag);
    netInterfaceSelectEl.value = currentValue;
  }

  function syncNetworkInputsFromState() {
    netInterfaceSelectEl.value = state.address || '';
    netWanInputEl.value = state.wan || '';
    networkDirty = false;
    netErrorEl.hidden = true;
    netErrorEl.textContent = '';
  }

  function updateNetworkDirtyFlag() {
    if (!hasState) {
      networkDirty = false;
      return;
    }
    var curAddr = netInterfaceSelectEl.value || '';
    var curWan = netWanInputEl.value.trim();
    networkDirty = curAddr !== (state.address || '') || curWan !== (state.wan || '');
  }

  // -------------------------------------------------------------------------
  // QR Countdown Ticker
  // -------------------------------------------------------------------------

  function manageQrTicker() {
    if (qrTickerId) {
      window.clearInterval(qrTickerId);
      qrTickerId = 0;
    }
    if (isQrDisplayable() && state.expiresAt > 0) {
      qrTickerId = window.setInterval(function () {
        renderQrCountdown();
      }, 500);
    }
  }

  function renderQrCountdown() {
    if (!isQrDisplayable()) return;

    if (!state.expiresAt) {
      qrCardEl.setAttribute('data-expired', 'false');
      qrExpiredMaskEl.hidden = true;
      qrCountdownPillEl.setAttribute('data-tone', 'sapphire');
      qrCountdownPillEl.textContent = isRouteQrActive() ? '仅同步地址' : '一次性有效';
      qrTtlBarWrapEl.hidden = true;
      renderManualInfo();
      return;
    }

    var remaining = state.expiresAt - Date.now();
    if (remaining <= 0) {
      qrCardEl.setAttribute('data-expired', 'true');
      qrExpiredMaskEl.hidden = false;
      qrCountdownPillEl.setAttribute('data-tone', 'rose');
      qrCountdownPillEl.textContent = '已过期';
      qrTtlBarWrapEl.hidden = false;
      qrTtlFillEl.style.transform = 'scaleX(0)';
      clearAndCollapseManualInfo(true);
      qrManualWrapEl.hidden = true;
      if (qrTickerId) {
        window.clearInterval(qrTickerId);
        qrTickerId = 0;
      }
      return;
    }

    qrCardEl.setAttribute('data-expired', 'false');
    qrExpiredMaskEl.hidden = true;
    qrCountdownPillEl.setAttribute('data-tone', remaining <= 20000 ? 'champagne' : 'sapphire');
    qrCountdownPillEl.textContent = '剩余 ' + formatCountdown(remaining);
    qrTtlBarWrapEl.hidden = false;

    var ratio = qrSpanMs > 0 ? Math.max(0, Math.min(1, remaining / qrSpanMs)) : 1;
    qrTtlFillEl.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
    renderManualInfo();
  }

  // -------------------------------------------------------------------------
  // View Switching
  // -------------------------------------------------------------------------

  var clockHandle = 0;
  var clockEl = document.getElementById('standby-clock');
  function syncStandbyClock() {
    clearTimeout(clockHandle);
    var left = state.standby && state.paired ? state.standbyUntil - Date.now() : 0;
    var seconds = Math.ceil(left / 1000);
    var visible = seconds > 0 && seconds <= 1800;
    clockEl.hidden = !visible;
    var next = visible ? ' · ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2,'0') + ' 后断开' : '';
    if (clockEl.textContent !== next) clockEl.textContent = next;
    if (visible && currentView === 'devices' && !document.hidden) {
      clockHandle = setTimeout(syncStandbyClock, left - (seconds - 1) * 1000 + 5);
    }
  }
  document.addEventListener('visibilitychange', syncStandbyClock);

  function renderEntry(serving) {
    var published = !!(serving && state.lan);
    document.getElementById('publication-tag').hidden = !published;
    pcCopyLanBtn.disabled = !published;
    pcLanValueEl.textContent = published ? state.lan : '暂未公布';
    pcLanValueEl.title = published ? state.lan : '';
    var selected = state.interfaces.find(function (i) { return i.address === state.address; });
    var adapter = document.getElementById('entry-adapter-value');
    adapter.textContent = selected ? selected.name || selected.address : state.address || '自动选择';
    adapter.title = selected ? selected.name + ' · ' + selected.address : adapter.textContent;
    var wan = document.getElementById('entry-public-value');
    var address = state.hasPublicEndpoint ? state.publicEndpoint : state.wan;
    wan.textContent = serving && address ? address : state.wan ? '已配置，未公布' : '未配置';
    wan.title = wan.textContent;
    document.getElementById('pair-note').textContent = canRequestRouteQr() ?
      '网卡或地址变更后，可用已配对的手机扫码更新连接地址。' :
      '只允许已配对的手机访问。更换手机前，请先撤销当前授权。';
  }

  function switchView(nextView) {
    if (nextView !== 'devices' && nextView !== 'settings') return;
    if (nextView !== 'devices') {
      clearAndCollapseManualInfo(false);
    }
    currentView = nextView;
    syncStandbyClock();
    appEl.setAttribute('data-view', currentView);

    var isDevices = currentView === 'devices';
    viewDevicesEl.hidden = !isDevices;
    viewSettingsEl.hidden = isDevices;

    navDevicesBtn.classList.toggle('is-active', isDevices);
    navSettingsBtn.classList.toggle('is-active', !isDevices);
    if (isDevices) {
      navDevicesBtn.setAttribute('aria-current', 'page');
      navSettingsBtn.removeAttribute('aria-current');
    } else {
      navSettingsBtn.setAttribute('aria-current', 'page');
      navDevicesBtn.removeAttribute('aria-current');
    }

    mainStageEl.scrollTop = 0;
    syncChromeScroll();
    chromeContextLabelEl.textContent = isDevices ? '全部设备' : '网络与设置';
  }

  function syncChromeScroll() {
    windowChromeEl.setAttribute('data-scrolled', mainStageEl.scrollTop > 4 ? 'true' : 'false');
  }

  function isFallbackDragActive() {
    return hasState && state.hasCustomChrome && state.nativeDrag === false;
  }

  function isDragSurfaceTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (!target.closest('[data-window-drag="true"]')) return false;
    if (target.closest('[data-window-nodrag="true"], button, input, select, textarea, a, [role="button"], [role="switch"]')) {
      return false;
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Main Render Function
  // -------------------------------------------------------------------------

  function applyServiceButton(btn) {
    if (!hasState) {
      btn.disabled = true;
      btn.textContent = '等待服务';
      btn.removeAttribute('data-service-action');
      return;
    }
    if (state.status === 'starting') {
      btn.disabled = true;
      btn.textContent = '启动中…';
      btn.removeAttribute('data-service-action');
      return;
    }

    var isPausedOrError = state.status === 'paused' || state.status === 'error';
    var action = isPausedOrError ? 'resume' : 'pause';
    btn.setAttribute('data-service-action', action);
    btn.disabled = pending.service;

    if (pending.service) {
      btn.textContent = action === 'resume' ? '正在恢复…' : '正在暂停…';
    } else if (action === 'resume') {
      btn.textContent = '恢复服务';
    } else {
      btn.textContent = '暂停服务';
    }

    btn.classList.remove('btn-primary', 'btn-surface');
    btn.classList.add(action === 'resume' ? 'btn-primary' : 'btn-surface');
  }

  function restoreFocusFromHiddenPhoneGroup() {
    if (currentView === 'devices') {
      if (!pairBannerEl.hidden && !bannerShowQrBtn.hidden && !bannerShowQrBtn.disabled) {
        bannerShowQrBtn.focus();
        return;
      }
      if (!sidebarToggleServiceBtn.disabled) {
        sidebarToggleServiceBtn.focus();
        return;
      }
      devicesHeadingEl.focus();
      return;
    }
    navDevicesBtn.focus();
  }

  function resolveDiscoveryPresentation() {
    var hasLocalNetwork = Boolean(state.lan || (state.interfaces && state.interfaces.length > 0));

    if (state.status === 'paused') {
      if (state.discoveryEnabled) {
        return {
          label: '服务已暂停',
          tone: 'champagne',
          desc: '本机服务当前已暂停，暂不可协助建立直连；恢复服务后将自动重新同步公共信令状态。',
        };
      }
      return {
        label: '已关闭',
        tone: 'neutral',
        desc: '外网直连未开启，且本机服务当前已暂停；恢复服务后可在局域网使用或按需开启。',
      };
    }

    if (state.status === 'error') {
      if (!hasLocalNetwork) {
        if (state.discoveryEnabled) {
          return {
            label: '本机不可用',
            tone: 'rose',
            desc: '当前本机服务异常且无可用局域网网卡，本机暂不可用，无法通过公共信令或局域网建立连接；待网络与服务恢复后将自动同步状态。',
          };
        }
        return {
          label: '已关闭',
          tone: 'neutral',
          desc: '外网直连未开启；当前本机服务异常且无可用局域网网卡，本机暂不可用，请待网络与服务恢复后重试。',
        };
      }
      if (state.discoveryEnabled) {
        return {
          label: '服务异常',
          tone: 'rose',
          desc: '本机服务当前异常，外网直连协助暂不可用；请先排查错误或恢复服务，恢复后将重新同步信令状态。',
        };
      }
      return {
        label: '已关闭',
        tone: 'neutral',
        desc: '外网直连未开启，且本机服务当前异常，本机暂不可用；请先排查错误或恢复服务。',
      };
    }

    if (state.status === 'starting') {
      if (state.discoveryEnabled) {
        return {
          label: '等待服务就绪',
          tone: 'sapphire',
          desc: '本机服务正在启动，就绪后将重新同步公共信令协助状态。',
        };
      }
      return {
        label: '已关闭',
        tone: 'neutral',
        desc: '外网直连未开启；待本机服务启动就绪后可在同一局域网下直连。',
      };
    }

    if (!state.discoveryEnabled || state.discoveryStatus === 'off') {
      return {
        label: DISCOVERY_META.off.label,
        tone: DISCOVERY_META.off.tone,
        desc: hasLocalNetwork
          ? DISCOVERY_META.off.desc
          : '当前未启用外网直连协助；本机尚未上报可用局域网地址，待网络就绪后可在局域网直连。',
      };
    }

    if (state.discoveryStatus === 'unavailable') {
      return {
        label: DISCOVERY_META.unavailable.label,
        tone: DISCOVERY_META.unavailable.tone,
        desc: hasLocalNetwork
          ? DISCOVERY_META.unavailable.desc
          : '当前无法连接公共信令服务，且本机尚未检测到可用局域网地址，当前本机暂不可用，请检查网络连接。',
      };
    }

    return DISCOVERY_META[state.discoveryStatus] || DISCOVERY_META.off;
  }

  function render() {
    var showCustomChrome = hasState && state.hasCustomChrome;
    appEl.setAttribute('data-hydrated', hasState ? 'true' : 'false');
    appEl.setAttribute('data-status', hasState ? state.status : 'init');
    appEl.setAttribute('data-chrome', showCustomChrome ? 'custom' : 'native');
    appEl.setAttribute('data-maximized', showCustomChrome && state.maximized ? 'true' : 'false');
    windowChromeEl.hidden = !showCustomChrome;
    if (showCustomChrome) {
      winMaxIcoEl.toggleAttribute('hidden', state.maximized);
      winRestoreIcoEl.toggleAttribute('hidden', !state.maximized);
      winMaxBtn.setAttribute('aria-label', state.maximized ? '还原窗口' : '最大化');
      winMaxBtn.setAttribute('title', state.maximized ? '还原' : '最大化');
      chromeContextLabelEl.textContent = currentView === 'devices' ? '全部设备' : '网络与设置';
      syncChromeScroll();
    }

    var activeEl = document.activeElement;
    var wasPhoneGroupVisible = !phoneGroupEl.hidden;
    var focusInsidePhoneGroup = Boolean(activeEl && phoneGroupEl.contains(activeEl));
    var shouldRestorePhoneFocus =
      wasPhoneGroupVisible &&
      (!hasState || !state.paired) &&
      (focusInsidePhoneGroup ||
        (pendingRevokeFocusReturn &&
          (!activeEl || activeEl === document.body || activeEl === document.documentElement)));

    var meta = hasState
      ? (state.reading ? {
          label:'会话模式',tone:'keep',sidebarSub:'手机正在查看会话',
          pcDesc:'桌面画面和声音已暂停。',settingsDesc:'会话内容只发给已配对的手机。'
        } : state.standby ? {
          label: '后台保持', tone: 'keep', sidebarSub: '画面和声音已暂停',
          pcDesc: '手机在后台保持连接。画面、声音和远程操作已暂停。',
          settingsDesc: '手机在后台保持连接，超时后会自动断开。'
        } : STATUS_META[state.status] || STATUS_META.error)
      : {
          label: '等待服务',
          tone: 'neutral',
          sidebarSub: '正在同步本机状态',
          pcDesc: '等待本机服务返回状态。',
          settingsDesc: '等待本机服务返回状态。',
        };

    // Sidebar status & count
    var serving = hasState && ['ready','connected','connecting','releasing'].includes(state.status);
    sidebarStatusDotEl.setAttribute('data-tone', serving ? 'emerald' : meta.tone);
    sidebarStatusTextEl.textContent = serving ? '服务运行中' : meta.label;
    sidebarStatusSubEl.textContent = serving ? (state.paired ? '仅限已配对手机访问' : '尚未授权手机') : meta.sidebarSub;
    applyServiceButton(sidebarToggleServiceBtn);
    appEl.classList.toggle('service-busy', !!(pending.service || (hasState && state.status === 'starting')));

    if (hasState) {
      navDeviceCountEl.hidden = false;
      navDeviceCountEl.textContent = state.paired ? '2' : '1';
    } else {
      navDeviceCountEl.hidden = true;
    }
    navDirtyDotEl.hidden = !networkDirty;

    // Global error banner (authentic backend error only)
    if (hasState && state.error) {
      errorBannerEl.hidden = false;
      errorBannerTextEl.textContent = state.error;
    } else {
      errorBannerEl.hidden = true;
      errorBannerTextEl.textContent = '';
    }

    // Boot state vs hydrated devices content
    bootCardEl.hidden = hasState;
    devicesContentEl.hidden = !hasState;

    if (hasState) {
      var showQrStage = isQrDisplayable();
      var qrAllowed = canRequestQr();
      var qrReason = getQrDisabledReason();

      // Pairing guide callout: shown ONLY when unpaired & QR stage is not open
      pairBannerEl.hidden = state.paired || showQrStage;
      bannerShowQrBtn.hidden = !qrAllowed;
      bannerShowQrBtn.disabled = !qrAllowed || pending.qr;
      if (qrReason && !state.paired) {
        bannerQrHintEl.hidden = false;
        bannerQrHintEl.textContent = qrReason;
      } else {
        bannerQrHintEl.hidden = true;
        bannerQrHintEl.textContent = '';
      }
      if (state.status === 'paused') {
        pairBannerDescEl.textContent = '本机服务当前已暂停。恢复服务并进入就绪状态后，可生成一次性二维码供手机 Fold Desk 扫码配对。';
      } else if (state.status === 'error') {
        pairBannerDescEl.textContent = '本机服务当前异常，暂不可生成二维码。请查看顶部提示、检查网络设置或点击“恢复服务”。';
      } else if (state.status === 'starting') {
        pairBannerDescEl.textContent = '本机服务正在启动，进入就绪状态后即可生成一次性二维码供手机扫码配对。';
      } else {
        pairBannerDescEl.textContent = '在手机上点「扫码连接电脑」。配对码仅在下方按钮被点击后生成。';
      }

      // Live connected callout (when paired & connected)
      var showLiveBanner = state.paired;
      var activePhone = showLiveBanner && state.status === 'connected' && !state.standby;
      var busyStage = activePhone && (pending.file || ['choosing','confirming','sending'].includes(state.fileStage));
      var waiting = ['starting','connecting','releasing'].includes(state.status);
      liveBannerEl.dataset.tone = state.status === 'ready' ? 'neutral' : meta.tone;
      liveBannerEl.classList.toggle('is-busy', !!(waiting || busyStage || pending.service));
      pairBannerEl.classList.toggle('is-busy', !!(pending.qr || waiting));
      document.getElementById('paired-info').hidden = !state.paired || showQrStage;
      document.getElementById('device-total').textContent = state.paired ? '2' : '1';
      syncStandbyClock();
      liveBannerEl.hidden = !showLiveBanner;
      liveBannerEl.classList.toggle('is-keep', !!state.standby);
      if (showLiveBanner) {
        liveBannerTitleEl.textContent = getPhoneDisplayName();
        document.getElementById('live-status').textContent = meta.label;
        var stages = {
          choosing: '请在选取窗口中点击「选择电脑文件」，也可拖入一个文件。',
          confirming: '等待手机确认接收。手机拒绝时不会发送文件内容。',
          sending: '文件正在传输。请保持手机端 Fold Desk 在前台。',
          sent: '传输结束，尚未收到手机保存回执。',
          saved: '手机已确认保存，可在「下载 / Fold Desk」查看。',
          cancelled: '发送已取消，可以重新选择文件。',
          error: '发送未完成。请检查连接和文件大小，再重新选择。'
        };
        var desc = state.reading ? '手机正在查看会话。切回电脑模式后可传文件。' : state.standby ? '画面、声音和远程操作已暂停，回到前台可继续。'
          : !activePhone ? (state.status === 'ready' ? '在手机上打开 Fold Desk 即可连接这台电脑。' : meta.pcDesc)
          : pending.file ? '正在打开文件选择器…'
          : Object.prototype.hasOwnProperty.call(stages,state.fileStage) ? stages[state.fileStage] :
            '可选择或拖入一个本地文件，最大 512 MB。接收后保存在「下载 / Fold Desk」。';
        var descEl = document.getElementById('live-banner-desc');
        if (descEl.textContent !== desc) {
          descEl.textContent = desc;
          if (descEl.animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            descEl.getAnimations().forEach(function (anim) { anim.cancel(); });
            descEl.animate([{opacity:.45,transform:'translateY(3px)'},{opacity:1,transform:'none'}],
              {duration:175,easing:'cubic-bezier(.2,.8,.2,1)'});
          }
        }
      }
      liveSendFile.disabled = !activePhone || pending.service || busyStage;
      liveSendFile.setAttribute('aria-busy',String(!!busyStage));
      var hint = document.getElementById('send-hint');
      hint.hidden = !liveSendFile.disabled;
      hint.textContent = pending.service ? '等待服务切换' : state.reading ? '请先切回电脑模式' : state.standby ? '手机回到前台后可发送'
        : !activePhone ? '手机连接后可发送' : pending.file ? '打开选择器…' : busyStage ?
          ({choosing:'正在选择文件',confirming:'等待手机确认',sending:'正在发送文件'})[state.fileStage] : '';

      // One-time QR Stage (unpaired invite OR paired address-sync QR)
      var routeQr = isRouteQrActive();
      qrCardEl.hidden = !showQrStage;
      if (showQrStage) {
        if (qrImageEl.getAttribute('src') !== state.qr) {
          qrImageEl.setAttribute('src', state.qr);
        }
        if (routeQr) {
          qrKickerEl.textContent = '同步新地址（不含配对密钥）';
          qrTitleEl.textContent = '用已配对手机扫描更新新地址';
          qrStep1El.textContent = '在已配对手机打开 Fold Desk，进入面板「电脑配对 → 重新配对 → 扫码连接电脑」。';
          qrStep2El.textContent = '扫描左侧二维码后将保留原配对与证书固定校验，并立即切换到当前新地址。';
          qrPrivacyNoteEl.textContent = '仅包含局域网入口与本机证书指纹，不包含一次性配对码；未配对手机无法通过此码配对。';
          qrRefreshBtn.hidden = true;
          qrHideBtn.textContent = '收起地址二维码';
          qrManualToggleTextEl.textContent = '手动复制新地址';
          qrManualToggleSubEl.textContent = '也可在手机点“更换地址”粘贴当前新地址';
        } else {
          qrKickerEl.textContent = '一次性配对码';
          qrTitleEl.textContent = '使用手机 Fold Desk 扫描配对';
          qrStep1El.textContent = '在手机打开 Fold Desk，点击“扫码连接电脑”。';
          qrStep2El.textContent = '对准左侧二维码完成核验与配对，成功后将自动建立直连。';
          qrPrivacyNoteEl.textContent = '此二维码仅限本次一次性使用，过期或隐藏后自动失效，不保存明文凭据。';
          qrRefreshBtn.hidden = false;
          qrHideBtn.textContent = '隐藏二维码';
          qrManualToggleTextEl.textContent = '手动配对信息';
          qrManualToggleSubEl.textContent = '核对指纹或手动输入时展开';
        }
        qrRefreshBtn.disabled = !qrAllowed || pending.qr;
        qrMaskRefreshBtn.disabled = !qrAllowed || pending.qr;
        qrHideBtn.disabled = pending.qr;
        renderQrCountdown();
      } else {
        qrImageEl.removeAttribute('src');
        qrExpiredMaskEl.hidden = true;
        clearAndCollapseManualInfo(true);
        qrManualWrapEl.hidden = true;
      }

      // Local PC Card
      pcNameEl.textContent = getPcDisplayName();

      if (state.microphone) {
        pcMicChipEl.setAttribute('data-tone', 'emerald');
        pcMicTextEl.textContent = '虚拟麦克风已就绪';
        pcMicHelpBtn.hidden = true;
      } else {
        pcMicChipEl.setAttribute('data-tone', 'warn');
        pcMicTextEl.textContent = '虚拟麦克风未启用';
        pcMicHelpBtn.hidden = false;
      }

      pcAutostartChipEl.setAttribute('data-tone', state.autoStart ? 'sapphire' : 'neutral');
      pcAutostartTextEl.textContent = state.autoStart ? '登录启动已开启' : '登录启动已关闭';
      pcLanDualChipEl.hidden = !(state.lan && state.companionLan && state.status !== 'paused' && state.status !== 'error');
      renderEntry(serving);

      // Paired Phone Group (ONLY visible when real state.paired === true)
      phoneGroupEl.hidden = !state.paired;

      if (state.paired) {
        phoneGroupCountEl.textContent = '1';
        var phoneLabel = getPhoneDisplayName();
        var isConnected = state.status === 'connected';
        phonePairedCardEl.classList.toggle('is-connected', isConnected && !state.standby);
        phoneIconTileEl.classList.toggle('is-connected', isConnected && !state.standby);
        phonePairedCardEl.classList.toggle('is-keep', !!state.standby);
        phoneNameEl.textContent = phoneLabel;

        if (isConnected) {
          phoneStatusPillEl.setAttribute('data-tone', meta.tone);
          phoneStatusTextEl.textContent = meta.label;
          phoneDescEl.textContent = '已授权这台手机直连此电脑。';
        } else if (state.status === 'connecting' || state.status === 'releasing') {
          phoneStatusPillEl.setAttribute('data-tone', 'sapphire');
          phoneStatusTextEl.textContent = STATUS_META[state.status].label;
          phoneDescEl.textContent = STATUS_META[state.status].pcDesc;
        } else if (state.status === 'paused') {
          phoneStatusPillEl.setAttribute('data-tone', 'champagne');
          phoneStatusTextEl.textContent = '服务已暂停';
          phoneDescEl.textContent = '本机仅接受此已授权手机；恢复服务后可自动重连，如需更换手机请先撤销授权。';
        } else if (state.status === 'starting') {
          phoneStatusPillEl.setAttribute('data-tone', 'sapphire');
          phoneStatusTextEl.textContent = '等待服务';
          phoneDescEl.textContent = '本机服务启动完成后将自动接受此手机直连；如需更换手机，请先撤销授权。';
        } else if (state.status === 'error') {
          phoneStatusPillEl.setAttribute('data-tone', 'rose');
          phoneStatusTextEl.textContent = '暂不可连';
          phoneDescEl.textContent = '本机服务当前异常，恢复后将接受此手机自动直连；如需更换手机，请先撤销授权。';
        } else {
          phoneStatusPillEl.setAttribute('data-tone', 'neutral');
          phoneStatusTextEl.textContent = '未连接';
          phoneDescEl.textContent = '本机仅接受此已授权手机，下次打开手机端 Fold Desk 将自动直连；换机请先撤销授权。';
        }

        phoneRouteQrBtn.hidden = !canRequestRouteQr() || routeQr;
        phoneRouteQrBtn.disabled = pending.qr || pending.revoke;
        phoneRevokeBtn.disabled = pending.revoke;
        phoneRevokeBtn.setAttribute('aria-expanded', revokeConfirmOpen ? 'true' : 'false');
        revokeConfirmEl.hidden = !revokeConfirmOpen;
        revokeConfirmTitleEl.textContent = '确认撤销“' + phoneLabel + '”的配对授权？';
        revokeConfirmBtn.disabled = pending.revoke;
        revokeConfirmBtn.textContent = pending.revoke ? '正在撤销…' : '确认撤销手机';
        revokeCancelBtn.disabled = pending.revoke;
      } else {
        revokeConfirmOpen = false;
        revokeConfirmEl.hidden = true;
        phoneRevokeBtn.setAttribute('aria-expanded', 'false');
      }
    } else {
      phoneGroupEl.hidden = true;
      clearAndCollapseManualInfo(true);
      pcMicHelpBtn.hidden = true;
    }

    if (shouldRestorePhoneFocus) {
      pendingRevokeFocusReturn = false;
      restoreFocusFromHiddenPhoneGroup();
    } else if (!hasState || !state.paired) {
      pendingRevokeFocusReturn = false;
    }

    // Settings View
    settingsStatusPillEl.setAttribute('data-tone', meta.tone);
    settingsStatusTextEl.textContent = meta.label;
    settingsServiceDescEl.textContent = meta.settingsDesc;

    readerSwitch.disabled = !hasState || !state.paired || state.status==='error';
    readerSwitch.setAttribute('aria-checked',state.paired && state.readerAllowed?'true':'false');
    autostartSwitchBtn.disabled = !hasState || pending.autoStart;
    autostartSwitchBtn.setAttribute('aria-checked', state.autoStart ? 'true' : 'false');

    // WAN Direct Discovery (shown ONLY when host supplies discovery fields)
    var showDiscovery = hasState && state.hasDiscovery;
    discoveryCardEl.hidden = !showDiscovery;
    if (showDiscovery) {
      var dMeta = resolveDiscoveryPresentation();
      discoveryStatusPillEl.setAttribute('data-tone', dMeta.tone);
      discoveryStatusTextEl.textContent = dMeta.label;
      discoveryStatusDescEl.textContent = dMeta.desc;
      discoverySwitchBtn.disabled = !hasState || pending.discovery;
      discoverySwitchBtn.setAttribute('aria-checked', state.discoveryEnabled ? 'true' : 'false');
      discoverySyncNoteEl.hidden = !pending.discovery;
    }

    // Network summary (only shown inside Settings once hydrated)
    netActiveSummaryEl.hidden = !hasState;
    if (hasState) {
      netLanValueEl.textContent = state.lan || '自动检测中';
      netCopyLanBtn.hidden = !state.lan;
      netCopyV6Btn.hidden = !state.companionLan;
      if (state.companionLan) {
        netLanSubEl.hidden = false;
        netLanSubEl.textContent = '同时监听双栈 IPv6：' + state.companionLan;
      } else {
        netLanSubEl.hidden = true;
        netLanSubEl.textContent = '';
      }
      var serviceStopped = state.status === 'paused' || state.status === 'error';
      if (serviceStopped) {
        netWanSourceBadgeEl.hidden = false;
        netWanSourceBadgeEl.setAttribute('data-tone', state.status === 'paused' ? 'champagne' : 'neutral');
        netWanSourceBadgeEl.textContent = state.status === 'paused' ? '已暂停 · 当前未公布' : '服务异常 · 当前未公布';
        netWanSubEl.hidden = false;
        if (state.publicEndpoint) {
          netWanValueEl.textContent = '上次记录：' + state.publicEndpoint;
          netWanSubEl.textContent = state.status === 'paused'
            ? '本机服务已暂停，当前未对外公布该公网入口；恢复服务后将重新确认。'
            : '本机服务当前异常，以上仅为上次记录，当前未对外公布。';
        } else {
          netWanValueEl.textContent = state.status === 'paused'
            ? '服务已暂停，当前未公布公网入口'
            : '服务异常，当前未公布公网入口';
          netWanSubEl.textContent = state.status === 'paused'
            ? '恢复服务后可重新在局域网或公网配置生效时使用。'
            : '请先排查服务异常或检查网卡设置。';
        }
      } else if (state.status === 'starting') {
        netWanSourceBadgeEl.hidden = false;
        netWanSourceBadgeEl.setAttribute('data-tone', 'neutral');
        netWanSourceBadgeEl.textContent = '启动中';
        netWanSubEl.hidden = false;
        if (state.publicEndpoint) {
          netWanValueEl.textContent = '上次记录：' + state.publicEndpoint;
          netWanSubEl.textContent = '服务正在启动，就绪后将更新实际公布入口；未验证外网连通性。';
        } else {
          netWanValueEl.textContent = '服务启动中，尚未公布公网入口';
          netWanSubEl.textContent = '服务就绪后即可在局域网直连。';
        }
      } else if (state.publicEndpoint) {
        netWanValueEl.textContent = state.publicEndpoint;
        netWanSourceBadgeEl.hidden = false;
        netWanSubEl.hidden = false;
        if (state.wan && sameEndpointUrl(state.wan, state.publicEndpoint)) {
          netWanSourceBadgeEl.setAttribute('data-tone', 'sapphire');
          netWanSourceBadgeEl.textContent = '手动配置';
          netWanSubEl.textContent = '已按手工公网入口公布；仅表示本机公布地址，未验证外网连通性。';
        } else if (state.wan) {
          netWanSourceBadgeEl.setAttribute('data-tone', 'champagne');
          netWanSourceBadgeEl.textContent = '自动探测';
          netWanSubEl.textContent = '本机当前公布此自动探测地址，未验证是否可从外网连通。';
        } else {
          netWanSourceBadgeEl.setAttribute('data-tone', 'champagne');
          netWanSourceBadgeEl.textContent = '自动探测';
          netWanSubEl.textContent = '由本机自动探测公布（如网卡公网 IPv6）；未验证是否可从外网连通。';
        }
      } else if (state.wan) {
        netWanValueEl.textContent = '暂无公布公网入口（可局域网使用）';
        netWanSourceBadgeEl.hidden = false;
        netWanSourceBadgeEl.setAttribute('data-tone', 'neutral');
        netWanSourceBadgeEl.textContent = '手动未生效';
        netWanSubEl.hidden = false;
        netWanSubEl.textContent = '已填写手工入口但主机当前未对外公布，局域网内仍可正常直连。';
      } else {
        netWanValueEl.textContent = '暂无公网入口（可局域网使用）';
        netWanSourceBadgeEl.hidden = true;
        netWanSourceBadgeEl.textContent = '';
        netWanSubEl.hidden = false;
        netWanSubEl.textContent = '当前没有公网入口，可在同一局域网下直连使用。';
      }
    }

    netInterfaceSelectEl.disabled = !hasState || pending.network;
    netWanInputEl.disabled = !hasState || pending.network;
    netDirtyBadgeEl.hidden = !networkDirty;
    netSaveBtn.disabled = !hasState || pending.network;
    netSaveBtn.textContent = pending.network ? '正在保存…' : '保存网络设置';
    netResetBtn.disabled = !hasState || !networkDirty || pending.network;
  }

  // -------------------------------------------------------------------------
  // Action Handlers
  // -------------------------------------------------------------------------

  function requestShowQr() {
    if (!canRequestQr() || pending.qr) return;
    setPending('qr', true);
    render();
    postAction({ action: 'showQr' });
    announce('已请求生成一次性配对二维码');
  }

  function requestShowRouteQr() {
    if (!canRequestRouteQr() || pending.qr) return;
    setPending('qr', true);
    render();
    postAction({ action: 'showRouteQr' });
    announce('已请求生成同步新地址二维码');
  }

  function copyAddress(text, label) {
    if (!text) return;
    postAction({ action: 'copyText', text: text });
    showToast('已复制' + (label || '地址') + '：' + text, false);
    announce('已复制' + (label || '地址'));
  }

  function requestRefreshQr() {
    if (!canRequestQr() || pending.qr) return;
    clearAndCollapseManualInfo(true);
    setPending('qr', true);
    render();
    postAction({ action: 'refreshQr' });
    announce('正在刷新一次性二维码');
  }

  function requestHideQr() {
    if (!isQrDisplayable() || pending.qr) return;
    clearAndCollapseManualInfo(true);
    setPending('qr', true);
    render();
    postAction({ action: 'hideQr' });
    announce('已隐藏配对二维码');
  }

  function requestServiceToggle(btn) {
    if (!hasState || pending.service) return;
    var action = btn.getAttribute('data-service-action');
    if (action !== 'pause' && action !== 'resume') return;
    if (action === 'pause') {
      clearAndCollapseManualInfo(true);
    }
    setPending('service', true);
    render();
    postAction({ action: action });
    announce(action === 'pause' ? '正在暂停服务' : '正在恢复服务');
  }

  function requestMicrophoneHelp() {
    if (!hasState || state.microphone) return;
    postAction({ action: 'microphoneHelp' });
    announce('已请求打开虚拟麦克风官方驱动指引');
  }

  function requestRevokePhone() {
    if (!hasState || !state.paired || pending.revoke) return;
    if (document.activeElement && phoneGroupEl.contains(document.activeElement)) {
      pendingRevokeFocusReturn = true;
    }
    setPending('revoke', true);
    render();
    postAction({ action: 'revoke' });
    showToast('已提交撤销手机授权请求', false);
    announce('已请求撤销手机授权');
  }

  function requestAutoStartToggle() {
    if (!hasState || pending.autoStart) return;
    var nextEnabled = !state.autoStart;
    setPending('autoStart', true);
    render();
    postAction({ action: 'setAutoStart', enabled: nextEnabled });
    announce(nextEnabled ? '已开启登录时启动 Fold Desk' : '已关闭登录时启动 Fold Desk');
  }

  function requestDiscoveryToggle() {
    if (!hasState || !state.hasDiscovery || pending.discovery) return;
    var nextValue = !state.discoveryEnabled;
    setPending('discovery', true);
    render();
    postAction({ action: 'discovery', value: nextValue });
    announce(nextValue ? '已提交开启外网直连请求，等待本机状态同步' : '已提交关闭外网直连请求，等待本机状态同步');
  }

  function requestSaveNetwork(event) {
    event.preventDefault();
    if (!hasState || pending.network) return;

    var wanCheck = validateWanInput(netWanInputEl.value);
    if (!wanCheck.ok) {
      netErrorEl.textContent = wanCheck.message;
      netErrorEl.hidden = false;
      netWanInputEl.focus();
      announce(wanCheck.message);
      return;
    }

    netErrorEl.hidden = true;
    netErrorEl.textContent = '';

    var selectedAddress = netInterfaceSelectEl.value || '';
    networkDirty = false;
    setPending('network', true);
    render();
    postAction({
      action: 'saveNetwork',
      address: selectedAddress,
      wan: wanCheck.value,
    });
    showToast('已保存网络设置', false);
    announce('已提交网络设置');
  }

  function requestQuit() {
    postAction({ action: 'quit' });
  }

  // -------------------------------------------------------------------------
  // Event Wiring (zero inline handlers)
  // -------------------------------------------------------------------------

  navDevicesBtn.addEventListener('click', function () {
    switchView('devices');
  });

  navSettingsBtn.addEventListener('click', function () {
    switchView('settings');
  });

  document.getElementById('entry-adapter').addEventListener('click', function () { pcNetworkBtn.click(); });
  document.getElementById('entry-public').addEventListener('click', function () {
    switchView('settings');
    if (!netWanInputEl.disabled) netWanInputEl.focus();
  });
  pcNetworkBtn.addEventListener('click', function () {
    switchView('settings');
    if (!netInterfaceSelectEl.disabled) {
      netInterfaceSelectEl.focus();
    }
  });

  pcAutostartChipEl.addEventListener('click', function () {
    switchView('settings');
    if (!autostartSwitchBtn.disabled) {
      autostartSwitchBtn.focus();
    }
  });

  bannerShowQrBtn.addEventListener('click', requestShowQr);
  phoneRouteQrBtn.addEventListener('click', requestShowRouteQr);
  pcCopyLanBtn.addEventListener('click', function () {
    copyAddress(state.lan, '局域网地址');
  });
  manualCopyLanBtn.addEventListener('click', function () {
    copyAddress(state.lan, '局域网地址');
  });
  netCopyLanBtn.addEventListener('click', function () {
    copyAddress(state.lan, '局域网 IPv4 地址');
  });
  netCopyV6Btn.addEventListener('click', function () {
    copyAddress(state.companionLan, '局域网 IPv6 地址');
  });
  qrRefreshBtn.addEventListener('click', requestRefreshQr);
  qrMaskRefreshBtn.addEventListener('click', requestRefreshQr);
  qrHideBtn.addEventListener('click', requestHideQr);

  qrManualToggleBtn.addEventListener('click', function () {
    if (!canShowManualInfo()) {
      clearAndCollapseManualInfo(true);
      return;
    }
    manualInfoOpen = !manualInfoOpen;
    renderManualInfo();
  });

  pcMicHelpBtn.addEventListener('click', requestMicrophoneHelp);

  sidebarToggleServiceBtn.addEventListener('click', function () {
    requestServiceToggle(sidebarToggleServiceBtn);
  });
  liveSendFile.addEventListener('click', function () {
    if (!hasState || liveSendFile.disabled || state.status!=='connected' || !state.paired || state.standby) return;
    setPending('file',true);
    render();
    if (!postAction({action:'sendFile'})) {
      setPending('file',false);
      render();
      document.getElementById('live-banner-desc').textContent='无法打开文件选择器，请检查电脑主机是否正在运行。';
    }
  });

  phoneRevokeBtn.addEventListener('click', function () {
    if (!hasState || !state.paired || pending.revoke) return;
    revokeConfirmOpen = !revokeConfirmOpen;
    render();
    if (revokeConfirmOpen) {
      revokeCancelBtn.focus();
    }
  });

  revokeCancelBtn.addEventListener('click', function () {
    revokeConfirmOpen = false;
    pendingRevokeFocusReturn = false;
    render();
    phoneRevokeBtn.focus();
  });

  revokeConfirmBtn.addEventListener('click', requestRevokePhone);

  document.addEventListener('focusin', function (event) {
    if (pendingRevokeFocusReturn && event.target && !phoneGroupEl.contains(event.target)) {
      pendingRevokeFocusReturn = false;
    }
  });

  autostartSwitchBtn.addEventListener('click', requestAutoStartToggle);
  discoverySwitchBtn.addEventListener('click', requestDiscoveryToggle);

  // Unified Custom Window Chrome Buttons & Legacy Runtime Drag Fallback
  winMinBtn.addEventListener('click', function () {
    postAction({ action: 'windowMinimize' });
  });

  winMaxBtn.addEventListener('click', function () {
    postAction({ action: 'windowToggleMaximize' });
  });

  winCloseBtn.addEventListener('click', function () {
    postAction({ action: 'windowClose' });
  });

  mainStageEl.addEventListener('scroll', syncChromeScroll, { passive: true });

  document.addEventListener('mousedown', function (event) {
    if (!isFallbackDragActive()) return;
    if (event.button !== 0 || event.detail >= 2) return;
    if (!isDragSurfaceTarget(event.target)) return;
    fallbackDrag = {
      x: event.clientX,
      y: event.clientY,
      sent: false,
    };
  });

  window.addEventListener('mousemove', function (event) {
    if (!fallbackDrag || fallbackDrag.sent) return;
    if (!isFallbackDragActive() || (event.buttons & 1) === 0) {
      fallbackDrag = null;
      return;
    }
    var dist = Math.hypot(event.clientX - fallbackDrag.x, event.clientY - fallbackDrag.y);
    if (dist >= DRAG_FALLBACK_THRESHOLD) {
      fallbackDrag.sent = true;
      fallbackDrag = null;
      postAction({ action: 'windowDrag' });
    }
  });

  window.addEventListener('mouseup', function () {
    fallbackDrag = null;
  });

  window.addEventListener('blur', function () {
    fallbackDrag = null;
  });

  document.addEventListener('dblclick', function (event) {
    if (!isFallbackDragActive()) return;
    if (!isDragSurfaceTarget(event.target)) return;
    fallbackDrag = null;
    event.preventDefault();
    postAction({ action: 'windowToggleMaximize' });
  });

  document.addEventListener('contextmenu', function (event) {
    if (!isFallbackDragActive()) return;
    if (!isDragSurfaceTarget(event.target)) return;
    fallbackDrag = null;
    event.preventDefault();
    postAction({ action: 'windowMenu' });
  });

  netInterfaceSelectEl.addEventListener('change', function () {
    updateNetworkDirtyFlag();
    netErrorEl.hidden = true;
    render();
  });

  netWanInputEl.addEventListener('input', function () {
    updateNetworkDirtyFlag();
    if (!netErrorEl.hidden) {
      netErrorEl.hidden = true;
      netErrorEl.textContent = '';
    }
    render();
  });

  netResetBtn.addEventListener('click', function () {
    if (!hasState) return;
    syncNetworkOptions();
    syncNetworkInputsFromState();
    render();
    showToast('已还原为当前生效的网络设置', false);
  });

  networkFormEl.addEventListener('submit', requestSaveNetwork);

  sidebarQuitBtn.addEventListener('click', requestQuit);

  window.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && revokeConfirmOpen) {
      event.preventDefault();
      revokeConfirmOpen = false;
      render();
      phoneRevokeBtn.focus();
    }
  });

  window.addEventListener('pagehide', function () {
    clearAndCollapseManualInfo(true);
  });

  // -------------------------------------------------------------------------
  // Host State Listener & Startup Ready Handshake
  // -------------------------------------------------------------------------

  function handleHostMessage(event) {
    var payload = event ? event.data : null;
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch (_err) {
        return;
      }
    }
    if (!payload || typeof payload !== 'object' || payload.type !== 'state') {
      return;
    }
    applyStateMessage(payload);
  }

  var bridge = getWebViewBridge();
  if (bridge && typeof bridge.addEventListener === 'function') {
    bridge.addEventListener('message', handleHostMessage);
  }

  render();
  postAction({ action: 'ready' });
})();
