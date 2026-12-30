import {slot,flag,scoped,slotLabel} from './form.js';
import {glyph} from './glyph.js';
import {createController} from './controller.js';
import {mountLayouts} from './layout-schemes.js';
import {snapPlacement, normalizePlacement, projectPlacement} from './placement.js';
import {
  mountJoystickInput,
  DEFAULT_JOYSTICK_SENSITIVITY,
  readJoystickSensitivity,
  saveJoystickSensitivity,
} from './live-input.js';

// ---------------------------------------------------------------------------
// 常量与契约边界
// ---------------------------------------------------------------------------

const VALID_STATUSES = new Set([
  'idle',
  'connecting',
  'connected',
  'credentials',
  'error',
  'disconnected',
  'preview',
]);

const ALLOWED_CREDENTIAL_FIELDS = ['target', 'username', 'password'];

const CREDENTIAL_FIELD_META = {
  target: {
    label: '连接目标',
    type: 'text',
    placeholder: '输入连接目标',
    emptyMessage: '请输入连接目标',
    trim: true,
  },
  username: {
    label: '用户名',
    type: 'text',
    placeholder: '输入用户名',
    emptyMessage: '请输入用户名',
    trim: true,
  },
  password: {
    label: '控制密码',
    type: 'password',
    placeholder: '输入远程桌面控制密码',
    emptyMessage: '请输入控制密码',
    trim: false,
  },
};

const MOUSE_LABELS = {MouseLeft: '左键', MouseRight: '右键', MouseWheel: '滚轮'};
const MOUSE_KEY_IDS = new Set(Object.keys(MOUSE_LABELS));
const SCREEN_ACTION_IDS = new Set(['MouseMove', 'VirtualKeyboard', 'PhoneImage', 'DesktopRecord']);
const ARROW_KEY_IDS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

const MAX_KEYS_COUNT = 80;
const MAX_CHORD_LENGTH = 4;
const MAX_LABEL_LENGTH = 24;
const MIN_KEY_SIZE = 24;
const MAX_KEY_SIZE = 180;
const DEFAULT_KEY_SIZE = 72;
const DEFAULT_ARROW_SIZE = 54;
const DEFAULT_MOUSE_SIZE = 64;
const DEFAULT_JOYSTICK_SIZE = 96;
const DEFAULT_KEYBOARD_SIZE = 82;
const DEFAULT_KEY_OPACITY = 0.86;
const LOW_OPACITY_THRESHOLD = 0.28;
const SNAP_THRESHOLD = 8;
const DRAG_SLOP = 4;
const DOCK_STORAGE_KEY = 'FoldDesk.editDock.v1';
const DOCK_DRAG_SLOP = 8;
const DOCK_MARGIN = 8;

const SVG_NS = 'http://www.w3.org/2000/svg';

// 常用快捷组合模板（所有键 ID 均会以 ctl.keyChoices 过滤校验）
const QUICK_PRESETS = [
  {label: '切窗', keys: ['AltLeft', 'Tab']},
  {label: '桌面', keys: ['MetaLeft', 'KeyD']},
  {label: '关标签', keys: ['ControlLeft', 'KeyW']},
  {label: '恢复页', keys: ['ControlLeft', 'ShiftLeft', 'KeyT']},
  {label: '刷新', keys: ['F5']},
  {label: '保存', keys: ['ControlLeft', 'KeyS']},
  {label: '查找', keys: ['ControlLeft', 'KeyF']},
  {label: '锁屏', keys: ['MetaLeft', 'KeyL']},
];

// ---------------------------------------------------------------------------
// DOM 引用
// ---------------------------------------------------------------------------

const appEl = document.getElementById('app');
const screenEl = document.getElementById('screen');
const statusLabelEl = document.getElementById('status-label');
const connBtn = document.getElementById('conn-btn');
const orientPortraitBtn = document.getElementById('orient-portrait');
const orientLandscapeBtn = document.getElementById('orient-landscape');
const toggleKeysBtn = document.getElementById('toggle-keys-btn');
const toggleKeysLabelEl = document.getElementById('toggle-keys-label');
const editModeBtn = document.getElementById('edit-mode-btn');
const quickAddBtn = document.getElementById('quick-add-btn');
const batchAdjustBtn = document.getElementById('batch-adjust-btn');
const keysListBtn = document.getElementById('keys-list-btn');
const editDoneBtn = document.getElementById('edit-done-btn');
const batchExitBtn = document.getElementById('batch-exit-btn');

const previewHudEl = document.getElementById('preview-hud');
const previewHudPillEl = document.getElementById('preview-hud-pill');
const previewReadoutEl = document.getElementById('preview-readout');

const guideXEl = document.getElementById('guide-x');
const guideYEl = document.getElementById('guide-y');
const snapSpacingLayerEl = document.getElementById('snap-spacing-layer');
const snapReadoutEl = document.getElementById('snap-readout');

const batchHullLayerEl = document.getElementById('batch-hull-layer');
const batchHullEl = document.getElementById('batch-hull');
const batchHullTagEl = document.getElementById('batch-hull-tag');
const batchEdgeTopEl = document.getElementById('batch-edge-top');
const batchEdgeBottomEl = document.getElementById('batch-edge-bottom');
const batchEdgeLeftEl = document.getElementById('batch-edge-left');
const batchEdgeRightEl = document.getElementById('batch-edge-right');

const keyOverlayEl = document.getElementById('key-overlay');
const emptyStageHintEl = document.getElementById('empty-stage-hint');
const emptyAddBtn = document.getElementById('empty-add-btn');
const emptyResetBtn = document.getElementById('empty-reset-btn');

const stageOverlayEl = document.getElementById('stage-overlay');
const overlayElapsedEl = document.getElementById('overlay-elapsed');
const overlayTitleEl = document.getElementById('overlay-title');
const overlayMessageEl = document.getElementById('overlay-message');
const overlayErrorBoxEl = document.getElementById('overlay-error-box');
const overlayWaitPanelEl = document.getElementById('overlay-wait-panel');
const overlayWaitTitleEl = document.getElementById('overlay-wait-title');
const overlayActionsEl = document.getElementById('overlay-actions');
const overlayPrimaryBtn = document.getElementById('overlay-primary-btn');
const overlaySecondaryBtn = document.getElementById('overlay-secondary-btn');
const overlayLayoutBtn = document.getElementById('overlay-layout-btn');

const editDockPillEl = document.getElementById('edit-dock-pill');
const editDockGripEl = document.getElementById('edit-dock-grip');
const editHintTextEl = document.getElementById('edit-hint-text');
const dockRecenterBtn = document.getElementById('dock-recenter-btn');
const dockAddBtn = document.getElementById('dock-add-btn');
const dockBatchBtn = document.getElementById('dock-batch-btn');
const dockResetBtn = document.getElementById('dock-reset-btn');

const editInspectorEl = document.getElementById('edit-inspector');
const inspectorNameEl = document.getElementById('inspector-name');
const inspectorChordEl = document.getElementById('inspector-chord');
const inspEditBtn = document.getElementById('insp-edit-btn');
const inspDupBtn = document.getElementById('insp-dup-btn');
const inspDelBtn = document.getElementById('insp-del-btn');
const inspCloseBtn = document.getElementById('insp-close-btn');
const sizeSliderEl = document.getElementById('size-slider');
const sizeValueEl = document.getElementById('size-value');
const opacitySliderEl = document.getElementById('opacity-slider');
const opacityValueEl = document.getElementById('opacity-value');
const opacityRestoreBtn = document.getElementById('opacity-restore-btn');
const sensitivityControlEl = document.getElementById('sensitivity-control');
const sensitivitySliderEl = document.getElementById('sensitivity-slider');
const sensitivityValueEl = document.getElementById('sensitivity-value');
const sensitivityResetBtn = document.getElementById('sensitivity-reset-btn');

// 统一调整控制台
const batchPanelEl = document.getElementById('batch-panel');
const batchCountBadgeEl = document.getElementById('batch-count-badge');
const batchStateBadgeEl = document.getElementById('batch-state-badge');
const batchDockFlipBtn = document.getElementById('batch-dock-flip-btn');
const batchSizeTagEl = document.getElementById('batch-size-tag');
const batchSizeResetBtn = document.getElementById('batch-size-reset-btn');
const batchSizeValueEl = document.getElementById('batch-size-value');
const batchSizeSliderEl = document.getElementById('batch-size-slider');
const batchSizeCapEndEl = document.getElementById('batch-size-cap-end');
const batchSizeNoteEl = document.getElementById('batch-size-note');
const batchOpacityTagEl = document.getElementById('batch-opacity-tag');
const batchOpacityVisibleBtn = document.getElementById('batch-opacity-visible-btn');
const batchOpacityResetBtn = document.getElementById('batch-opacity-reset-btn');
const batchOpacityValueEl = document.getElementById('batch-opacity-value');
const batchOpacitySliderEl = document.getElementById('batch-opacity-slider');
const batchMoveStatusEl = document.getElementById('batch-move-status');
const batchMoveResetBtn = document.getElementById('batch-move-reset-btn');
const batchNudgeBtns = [...batchPanelEl.querySelectorAll('.batch-nudge-btn')];
const batchCancelBtn = document.getElementById('batch-cancel-btn');
const batchConfirmBtn = document.getElementById('batch-confirm-btn');

const toastEl = document.getElementById('toast');
const srLiveEl = document.getElementById('sr-live');

// 凭据弹窗
const credDialog = document.getElementById('credential-dialog');
const credForm = document.getElementById('credential-form');
const credDescEl = document.getElementById('cred-desc');
const credFieldsEl = document.getElementById('cred-fields');
const credErrorEl = document.getElementById('cred-error');
const credCancelBtn = document.getElementById('cred-cancel-btn');

// 添加 / 修改按键弹窗
const keyDialog = document.getElementById('key-dialog');
const keyForm = document.getElementById('key-form');
const keyDialogTitleEl = document.getElementById('key-dialog-title');
const keyCloseXBtn = document.getElementById('key-close-x');
const modeTabBtns = [...keyDialog.querySelectorAll('.mode-tab')];
const tabActionDotEl = document.getElementById('tab-action-dot');
const panelActionEl = document.getElementById('panel-action');
const actionAddBlockEl = document.getElementById('action-add-block');
const actionEditBlockEl = document.getElementById('action-edit-block');
const actionTouchpadStatusEl = document.getElementById('action-touchpad-status');
const actionKeyboardStatusEl = document.getElementById('action-keyboard-status');
const addTouchpadBtn = document.getElementById('add-touchpad-btn');
const addKeyboardBtn = document.getElementById('add-keyboard-btn');
const actionPairBlockEl = document.getElementById('action-pair-block');
const addActionPairBtn = document.getElementById('add-action-pair-btn');
const actionNameInput = document.getElementById('action-name-input');
const actionTileBtns = [...panelActionEl.querySelectorAll('.action-tile')];
const panelKeyboardEl = document.getElementById('panel-keyboard');
const panelDirectionEl = document.getElementById('panel-direction');
const panelMouseEl = document.getElementById('panel-mouse');
const mouseToTouchpadLink = document.getElementById('mouse-to-touchpad-link');
const keyNameInput = document.getElementById('key-name-input');
const clearChordBtn = document.getElementById('clear-chord-btn');
const chordChipsEl = document.getElementById('chord-chips');
const chordCountTipEl = document.getElementById('chord-count-tip');
const presetStripEl = document.getElementById('preset-strip');
const keyPickerGroupsEl = document.getElementById('key-picker-groups');
const dirBatchBlockEl = document.getElementById('dir-batch-block');
const addDpadPackBtn = document.getElementById('add-dpad-pack-btn');
const dirSingleGridEl = document.getElementById('dir-single-grid');
const mouseBatchBlockEl = document.getElementById('mouse-batch-block');
const addMousePairBtn = document.getElementById('add-mouse-pair-btn');
const mouseNameInput = document.getElementById('mouse-name-input');
const mouseTileBtns = [...panelMouseEl.querySelectorAll('.mouse-tile')];
const keyFormErrorEl = document.getElementById('key-form-error');
const keyDialogFooterEl = document.getElementById('key-dialog-footer');
const keyCancelBtn = document.getElementById('key-cancel-btn');
const keySaveBtn = document.getElementById('key-save-btn');

// 全部按键清单弹窗
const keysListDialog = document.getElementById('keys-list-dialog');
const keysListSubEl = document.getElementById('keys-list-sub');
const keysInventoryListEl = document.getElementById('keys-inventory-list');
const listCloseXBtn = document.getElementById('list-close-x');
const listResetBtn = document.getElementById('list-reset-btn');
const listAddBtn = document.getElementById('list-add-btn');

// 恢复默认弹窗
const resetDialog = document.getElementById('reset-dialog');
const resetForm = document.getElementById('reset-form');
const resetCancelBtn = document.getElementById('reset-cancel-btn');

// ---------------------------------------------------------------------------
// 控制器初始化（唯一外部传输与持久化入口）
// ---------------------------------------------------------------------------

const ctl = createController(screenEl, onState);

const keyChoices = Array.isArray(ctl.keyChoices)
  ? ctl.keyChoices.filter(
      item => item && typeof item.id === 'string' && typeof item.label === 'string'
    )
  : [];

const keyLabelById = new Map(keyChoices.map(item => [item.id, item.label]));
const keyboardChoices = keyChoices.filter(item => !MOUSE_KEY_IDS.has(item.id) && !SCREEN_ACTION_IDS.has(item.id));
const hasMouseChoices = keyLabelById.has('MouseLeft') && keyLabelById.has('MouseRight');
const hasScreenActionChoices = keyLabelById.has('MouseMove') && keyLabelById.has('VirtualKeyboard');

// ---------------------------------------------------------------------------
// 应用状态
// ---------------------------------------------------------------------------

let state = {
  status: 'idle',
  message: '',
  fields: [],
};

let layout = [];
let isEditing = false;
let batchState = null;
let keysHidden = false;
let selectedIndex = -1;
let inspectorDirty = false;
let beaconIndices = new Set();
let beaconTimer = 0;

let toastTimer = 0;
let previewFlashTimer = 0;
let resizeRaf = 0;
let connectingStartedAt = 0;
let connectingTimer = 0;
let connectingElapsedSec = 0;
let reconnectTimer = 0;
const CONNECT_LONG_WAIT_SEC = 7;
const CONNECT_EXTENDED_WAIT_SEC = 18;

// 弹窗状态
let credReturnFocus = null;
let credCloseReason = null;
let activeCredFields = [];

let keyDialogReturnFocus = null;
let editingKeyIndex = -1;
let dialogTab = 'keyboard';
let draftKeys = [];
let draftMouseId = 'MouseLeft';
let draftActionId = 'MouseMove';
let userTouchedName = false;
let userTouchedMouseName = false;
let userTouchedActionName = false;

let imeActive = false;
let relativeSupported = null;
let lastUnsupportedToastAt = 0;

let dockPosition = null;
let dockDrag = null;
let suppressDockClickUntil = 0;

let keysListReturnFocus = null;
let resetReturnFocus = null;

// 2D 拖动 / 缩放手势状态
let activeGesture = null;
let releaseJoystick = () => {};

// 当前渲染出的浮层元素与几何缓存
let renderedNodes = [];
let renderedRects = [];
let lastRenderedBounds = {width: 0, height: 0};

// ---------------------------------------------------------------------------
// 通用工具与数据规范化（完整保留 position / size / opacity）
// ---------------------------------------------------------------------------

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value) {
  return clamp(value, 0, 1);
}

function clampSize(value) {
  return Math.round(clamp(value, MIN_KEY_SIZE, MAX_KEY_SIZE));
}

function cloneKeyItem(item) {
  if (!item || typeof item.label !== 'string' || !Array.isArray(item.keys)) return null;
  const copy = {
    label: item.label,
    keys: item.keys.filter(id => typeof id === 'string'),
  };
  if (Number.isFinite(item.position?.x) && Number.isFinite(item.position?.y)) {
    copy.position = {
      x: clamp01(item.position.x),
      y: clamp01(item.position.y),
    };
  }
  if (Number.isFinite(item.size)) {
    copy.size = clampSize(item.size);
  }
  if (Number.isFinite(item.opacity)) {
    copy.opacity = Number(clamp01(item.opacity).toFixed(3));
  }
  if (item.hidden === true) {
    copy.hidden = true;
  }
  return copy;
}

function cloneLayout(items) {
  if (!Array.isArray(items)) return [];
  return items.map(cloneKeyItem).filter(Boolean);
}

function isMouseKey(keys) {
  return Array.isArray(keys) && keys.length === 1 && MOUSE_KEY_IDS.has(keys[0]);
}

function isTouchpadKey(keys) {
  return Array.isArray(keys) && keys.length === 1 && keys[0] === 'MouseMove';
}

function isVirtualKeyboardKey(keys) {
  return Array.isArray(keys) && keys.length === 1 && keys[0] === 'VirtualKeyboard';
}

function isScreenActionKey(keys) {
  return Array.isArray(keys) && keys.length === 1 && SCREEN_ACTION_IDS.has(keys[0]);
}

function isArrowKey(keys) {
  return Array.isArray(keys) && keys.length === 1 && ARROW_KEY_IDS.has(keys[0]);
}

function getKeyKind(item) {
  if (isTouchpadKey(item.keys)) return 'touchpad';
  if (item.keys[0] === 'DesktopRecord') return 'record';
  if (item.keys[0] === 'PhoneImage') return 'image';
  if (isVirtualKeyboardKey(item.keys)) return 'keyboard';
  if (isMouseKey(item.keys)) return 'mouse';
  if (isArrowKey(item.keys)) return 'arrow';
  return item.keys.length > 1 ? 'chord' : 'single';
}

function formatItemBindingLabel(keys) {
  if (isTouchpadKey(keys)) return '圆形摇杆 · 相对移动';
  if (keys[0] === 'DesktopRecord') return '开始或停止桌面录制';
  if (keys[0] === 'PhoneImage') return '发送图片或视频';
  if (isVirtualKeyboardKey(keys)) return '中文输入法 / 组合键';
  return formatChord(keys, ' + ');
}

function measureOpticalUnits(text) {
  let units = 0;
  for (const ch of String(text || '')) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.0 : 0.58;
  }
  return units;
}

function getDefaultSizeForItem(item) {
  const kind = getKeyKind(item);
  if (kind === 'touchpad') return DEFAULT_JOYSTICK_SIZE;
  if (kind === 'record') return 84;
  if (kind === 'image') return 96;
  if (kind === 'keyboard') return DEFAULT_KEYBOARD_SIZE;
  if (kind === 'arrow') return DEFAULT_ARROW_SIZE;
  if (kind === 'mouse') return DEFAULT_MOUSE_SIZE;
  const labelUnits = measureOpticalUnits(item.label.trim());
  const chordLen = item.keys.length > 1 ? formatChord(item.keys, '+').length : 0;
  // 按中文/ASCII 视觉宽度与组合键长度给定均衡默认宽，确保“任务管理器”“截图”等在 320px 下亦完整无截断
  if (labelUnits >= 4.4 || chordLen >= 13) return 116;
  if (chordLen >= 10) return 82;
  if (labelUnits >= 3.2) return 88;
  if (labelUnits <= 1.2 && item.keys.length === 1) return 56;
  return DEFAULT_KEY_SIZE;
}

function getEffectiveSize(item) {
  return Number.isFinite(item.size) ? clampSize(item.size) : getDefaultSizeForItem(item);
}

function getEffectiveOpacity(item) {
  return Number.isFinite(item.opacity) ? clamp01(item.opacity) : DEFAULT_KEY_OPACITY;
}

function hasExplicitPosition(item) {
  return Boolean(item && item.position && Number.isFinite(item.position.x) && Number.isFinite(item.position.y));
}

function isElementVisibleBox(node) {
  if (!node || !node.isConnected || node.hidden) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
  }
  const box = node.getBoundingClientRect();
  return box.width > 0.5 && box.height > 0.5;
}

function getBatchTargetIndices(items, rects = renderedRects, nodes = renderedNodes) {
  const indices = [];
  const hasRects = Array.isArray(rects) && rects.length === items.length;
  const hasNodes = Array.isArray(nodes) && nodes.length === items.length;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || item.hidden === true) continue;
    if (hasNodes && nodes[i]) {
      const node = nodes[i];
      if (!isElementVisibleBox(node)) continue;
      const btn = node.querySelector('.pad-btn');
      if (btn && !isElementVisibleBox(btn)) continue;
    }
    if (hasRects) {
      const rect = rects[i];
      if (!rect || rect.width <= 0.5 || rect.height <= 0.5) continue;
    }
    indices.push(i);
  }
  return indices;
}

function isBatchAdjusting() {
  return Boolean(isEditing && batchState);
}

function computeRawKeyBoxForSize(item, sizeOverride) {
  const width = Number.isFinite(sizeOverride) ? clampSize(sizeOverride) : getEffectiveSize(item);
  const kind = getKeyKind(item);
  if (kind === 'touchpad') {
    return {width, height: width, radius: Math.round(width / 2)};
  }
  if (kind === 'mouse') {
    if (item.keys[0] === 'MouseWheel') {
      const w = Math.round(clamp(width * .73, MIN_KEY_SIZE, 132));
      return {width: w, height: Math.round(clamp(width * 1.36, MIN_KEY_SIZE, 196)), radius: Math.round(w / 2)};
    }
    if (item.keys[0] === 'MouseRight') {
      const w = Math.round(clamp(width * 0.80, MIN_KEY_SIZE, 148));
      const h = Math.round(clamp(width * 1.16, MIN_KEY_SIZE, 180));
      return {width: w, height: h, radius: Math.round(w / 2)};
    }
    return {width, height: width, radius: Math.round(width / 2)};
  }
  const isCompactSquare =
    kind === 'arrow' || (item.keys.length === 1 && kind !== 'keyboard' && measureOpticalUnits(item.label.trim()) <= 1.2);
  let height;
  if (isCompactSquare) {
    height = Math.round(clamp(width * 0.88, MIN_KEY_SIZE, 156));
  } else if (!Number.isFinite(sizeOverride) && !Number.isFinite(item.size)) {
    height = 48;
  } else {
    height = Math.round(clamp(width * 0.60, MIN_KEY_SIZE, 112));
  }
  const radius = Math.round(clamp(Math.min(width, height) * 0.28, 6, 24));
  return {width, height, radius};
}

function computeKeyBox(item, bounds) {
  const raw = computeRawKeyBoxForSize(item, undefined);
  const maxWidth = bounds.width > 0 ? Math.max(MIN_KEY_SIZE, Math.floor(bounds.width)) : MAX_KEY_SIZE;
  const maxHeight = bounds.height > 0 ? Math.max(MIN_KEY_SIZE, Math.floor(bounds.height)) : MAX_KEY_SIZE;
  const kind = getKeyKind(item);
  if (kind === 'touchpad' || (kind === 'mouse' && item.keys[0] === 'MouseLeft')) {
    const diameter = Math.min(raw.width, maxWidth, maxHeight);
    return {width: diameter, height: diameter, radius: Math.round(diameter / 2)};
  }
  const width = Math.min(raw.width, maxWidth);
  const height = Math.min(raw.height, maxHeight);
  const radius = kind === 'mouse'
    ? Math.round(Math.min(width, height) / 2)
    : Math.round(clamp(Math.min(width, height) * 0.28, 6, 24));
  return {width, height, radius};
}

// 极窄宽度下组合键副标题紧凑映射（点击/编辑/清单仍可查看完整绑定）
const SHORT_MODIFIER_MAP = {
  ControlLeft: 'C',
  ShiftLeft: 'S',
  AltLeft: 'A',
  MetaLeft: 'W',
  Escape: 'Esc',
  Backspace: 'Bksp',
  Delete: 'Del',
  Space: 'Spc',
  Enter: 'Ent',
};

function formatDisplayChord(keys, availablePx) {
  const full = formatChord(keys, '+');
  if (!full) return {text: '', full: ''};
  // 等宽字宽约 0.58 * fontSize，9.5px 下每字符约 5.6px
  if (full.length * 5.6 <= availablePx) {
    return {text: full, full};
  }
  const compact = keys
    .map(id => SHORT_MODIFIER_MAP[id] ?? keyLabelById.get(id) ?? id)
    .join('+');
  return {text: compact, full};
}

function computeOpticalFontSizes(item, rect) {
  const kind = getKeyKind(item);
  const padX = clamp(rect.width * 0.08, 3, 12) * 2;
  // Reserve both border pixels and a little space for glyph overhang on Chinese WebViews.
  const innerW = Math.max(16, rect.width - padX - 4);

  if (kind === 'arrow') {
    const fs = clamp(Math.min(rect.width, rect.height) * 0.44, 13, 34);
    return {labelFs: Number(fs.toFixed(1)), chordFs: 9.5};
  }

  const units = Math.max(1.6, measureOpticalUnits(item.label.trim()));
  const iconReserve = (kind === 'mouse' || kind === 'keyboard' || kind === 'image' || kind === 'record') && rect.width >= 48
    ? clamp(rect.width * 0.22, 12, 22) + 4
    : 0;
  const textBudget = Math.max(14, innerW - iconReserve);
  // 保证主名称所有字符无需猜测即可完整识读
  const maxByHeight = rect.height * (item.keys.length > 1 ? 0.34 : 0.42);
  const maxByWidth = textBudget / units;
  const baseTarget = Number.isFinite(item.size) ? clamp(rect.width * 0.2, 11, 16) : 13.5;
  const labelFs = clamp(Math.min(baseTarget, maxByWidth, maxByHeight), 9.5, 21);

  const chordInfo = formatDisplayChord(item.keys, innerW);
  const chordFit = chordInfo.text ? innerW / Math.max(4, chordInfo.text.length * 0.60) : 10;
  const chordFs = clamp(Math.min(10.5, rect.width * 0.135, chordFit), 8.5, 13);

  return {labelFs: Number(labelFs.toFixed(1)), chordFs: Number(chordFs.toFixed(1))};
}

function getOverlayBounds() {
  return {
    width: Math.max(1, keyOverlayEl.clientWidth),
    height: Math.max(1, keyOverlayEl.clientHeight),
  };
}

function formatChord(keys, separator = '+') {
  if (!Array.isArray(keys) || keys.length === 0) return '';
  return keys.map(id => keyLabelById.get(id) ?? id).join(separator);
}

function formatOpacityLabel(opacity) {
  const pct = Math.round(clamp01(opacity) * 100);
  if (pct === 0) return '0% 不可见';
  if (pct === 100) return '100% 可见';
  return `${pct}%`;
}

function announce(text) {
  srLiveEl.textContent = '';
  requestAnimationFrame(() => {
    srLiveEl.textContent = text;
  });
}

function showToast(message, isError = false) {
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.classList.toggle('is-error', isError);
  toastEl.hidden = false;
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
    toastEl.textContent = '';
    toastEl.classList.remove('is-error');
  }, 2800);
}

function restoreFocus(target, fallback) {
  const candidate = target && target.isConnected && !target.disabled ? target : fallback;
  if (candidate && candidate.isConnected && !candidate.disabled) {
    candidate.focus();
  }
}

function canSendInput() {
  return (state.status === 'connected' && !state.recovering) || state.status === 'preview';
}

function pulseHaptic(ms = 6) {
  try {
    if (window.FoldDeskNative?.keyTick) { window.FoldDeskNative.keyTick(); return; }
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.vibrate === 'function' &&
      navigator.userActivation?.hasBeenActive
    ) {
      navigator.vibrate(ms);
    }
  } catch {
    /* Haptics unavailable. */
  }
}

// ---------------------------------------------------------------------------
// 未设坐标默认键的自适应二维排布（零重叠、不挡中央、适配折叠/窄屏/横屏）
// ---------------------------------------------------------------------------

// 为 ctl.defaults 的 11 个默认键固定语义格位模板：单键被拖走、缩放、改名或删除后，
// 其余未设 position 的默认键严格保持原有可见格位，不因抽离某一项而重新挤排跳动。
const CANONICAL_DEFAULT_ROWS = [
  [
    {sig: '复制|ControlLeft+KeyC', label: '复制', keys: ['ControlLeft', 'KeyC']},
    {sig: '粘贴|ControlLeft+KeyV', label: '粘贴', keys: ['ControlLeft', 'KeyV']},
    {sig: '撤销|ControlLeft+KeyZ', label: '撤销', keys: ['ControlLeft', 'KeyZ']},
    {sig: '全选|ControlLeft+KeyA', label: '全选', keys: ['ControlLeft', 'KeyA']},
  ],
  [
    {sig: '截图|MetaLeft+ShiftLeft+KeyS', label: '截图', keys: ['MetaLeft', 'ShiftLeft', 'KeyS']},
    {sig: 'Esc|Escape', label: 'Esc', keys: ['Escape']},
    {sig: '退格|Backspace', label: '退格', keys: ['Backspace']},
    {sig: 'Del|Delete', label: 'Del', keys: ['Delete']},
  ],
  [
    {sig: '空格|Space', label: '空格', keys: ['Space']},
    {sig: 'Enter|Enter', label: 'Enter', keys: ['Enter']},
    {sig: '任务管理器|ControlLeft+ShiftLeft+Escape', label: '任务管理器', keys: ['ControlLeft', 'ShiftLeft', 'Escape']},
  ],
];

const DEFAULT_SLOT_MAP = new Map();
CANONICAL_DEFAULT_ROWS.forEach((rowDefs, row) => {
  rowDefs.forEach((def, col) => {
    DEFAULT_SLOT_MAP.set(def.sig, {row, col});
  });
});

function itemSignature(item) {
  return `${item.label}|${item.keys.join('+')}`;
}

function computeFallbackRects(items, bounds, boxes) {
  const result = new Map();
  const marginX = bounds.width < 360 ? 8 : 14;
  const marginBottom = bounds.height < 420 ? 10 : 16;
  const gapX = bounds.width < 360 ? 6 : 8;
  const gapY = bounds.height < 420 ? 6 : 8;

  // 为每个默认槽位仅匹配第一个未设显式 position 的默认键；其余未设坐标键归入 extras
  const slotOccupants = CANONICAL_DEFAULT_ROWS.map(rowDefs => new Array(rowDefs.length).fill(-1));
  const extras = [];
  let hasCanonicalAutoKey = false;

  items.forEach((item, index) => {
    if (item.position) return;
    const slot = DEFAULT_SLOT_MAP.get(itemSignature(item));
    if (slot && slotOccupants[slot.row][slot.col] === -1) {
      slotOccupants[slot.row][slot.col] = index;
      hasCanonicalAutoKey = true;
    } else {
      extras.push(index);
    }
  });

  if (hasCanonicalAutoKey) {
    // 每个默认槽位的占位尺寸：若该槽仍有未设坐标自动键则用其当前盒子（兼容批量调大小预览）；
    // 若该槽按键已被拖离/编辑/删除，则使用默认槽位固有尺寸保留原格位，避免同行/同列未操作键跳动。
    const slotBoxes = CANONICAL_DEFAULT_ROWS.map((rowDefs, r) =>
      rowDefs.map((def, c) => {
        const occ = slotOccupants[r][c];
        if (occ >= 0) return boxes[occ];
        return computeKeyBox({label: def.label, keys: def.keys}, bounds);
      })
    );

    // 在较宽横屏视口（如 840x380）分成左右底部两翼，最大化中央视野
    const isWideLandscape = bounds.width >= 600 && bounds.height <= 480;

    if (isWideLandscape) {
      // 左翼：row 0（固定 2×2 槽位），右翼：row 1（固定 2×2 槽位），底部居中：row 2（固定 3 槽一行）
      const leftCols = 2;
      const leftRows = Math.ceil(slotBoxes[0].length / leftCols);
      slotBoxes[0].forEach((box, colIdx) => {
        const occ = slotOccupants[0][colIdx];
        if (occ < 0) return;
        const r = Math.floor(colIdx / leftCols);
        const c = colIdx % leftCols;
        const cellW = Math.max(box.width, 72);
        const cellH = Math.max(box.height, 46);
        const x = marginX + c * (cellW + gapX);
        const y = bounds.height - marginBottom - (leftRows - r) * cellH - (leftRows - 1 - r) * gapY;
        result.set(occ, {
          x: clamp(x, 0, Math.max(0, bounds.width - box.width)),
          y: clamp(y, 0, Math.max(0, bounds.height - box.height)),
          width: box.width,
          height: box.height,
        });
      });

      const rightCols = 2;
      const rightRows = Math.ceil(slotBoxes[1].length / rightCols);
      slotBoxes[1].forEach((box, colIdx) => {
        const occ = slotOccupants[1][colIdx];
        if (occ < 0) return;
        const r = Math.floor(colIdx / rightCols);
        const c = colIdx % rightCols;
        const cellW = Math.max(box.width, 72);
        const cellH = Math.max(box.height, 46);
        const groupW = rightCols * cellW + (rightCols - 1) * gapX;
        const x = bounds.width - marginX - groupW + c * (cellW + gapX);
        const y = bounds.height - marginBottom - (rightRows - r) * cellH - (rightRows - 1 - r) * gapY;
        result.set(occ, {
          x: clamp(x, 0, Math.max(0, bounds.width - box.width)),
          y: clamp(y, 0, Math.max(0, bounds.height - box.height)),
          width: box.width,
          height: box.height,
        });
      });

      const row2Boxes = slotBoxes[2];
      const totalW =
        row2Boxes.reduce((sum, box) => sum + box.width, 0) +
        (row2Boxes.length - 1) * gapX;
      let cursorX = Math.round((bounds.width - totalW) / 2);
      row2Boxes.forEach((box, colIdx) => {
        const occ = slotOccupants[2][colIdx];
        if (occ >= 0) {
          const y = bounds.height - marginBottom - box.height;
          result.set(occ, {
            x: clamp(cursorX, 0, Math.max(0, bounds.width - box.width)),
            y: clamp(y, 0, Math.max(0, bounds.height - box.height)),
            width: box.width,
            height: box.height,
          });
        }
        cursorX += box.width + gapX;
      });
    } else {
      // 竖屏外屏 / 展开大屏：固定 3 行 11 槽网格排布，抽离任一键不引起其他未设位置键横纵跳动
      const rowHeights = slotBoxes.map(row => Math.max(...row.map(box => box.height)));
      let cursorY = bounds.height - marginBottom;

      for (let r = slotBoxes.length - 1; r >= 0; r--) {
        const row = slotBoxes[r];
        const rowH = rowHeights[r];
        cursorY -= rowH;

        const usableW = Math.max(120, bounds.width - marginX * 2);
        const tightUsableW = Math.max(120, bounds.width - 8);
        const sumW = row.reduce((sum, box) => sum + box.width, 0);
        const naturalW = sumW + (row.length - 1) * gapX;
        let effectiveGap = gapX;
        let rowScale = 1;
        if (naturalW > usableW) {
          effectiveGap = 4;
          const compactW = sumW + (row.length - 1) * effectiveGap;
          if (compactW > tightUsableW) {
            rowScale = clamp((tightUsableW - (row.length - 1) * effectiveGap) / sumW, 0.82, 1);
          }
        }
        const scaledWidths = row.map(box => (rowScale < 1 ? Math.floor(box.width * rowScale) : box.width));
        const rowTotalW =
          scaledWidths.reduce((s, w) => s + w, 0) + (row.length - 1) * effectiveGap;

        let cursorX = Math.max(0, Math.round((bounds.width - rowTotalW) / 2));
        row.forEach((box, c) => {
          const w = scaledWidths[c];
          const occ = slotOccupants[r][c];
          if (occ >= 0) {
            const y = cursorY + Math.round((rowH - box.height) / 2);
            result.set(occ, {
              x: clamp(cursorX, 0, Math.max(0, bounds.width - w)),
              y: clamp(y, 0, Math.max(0, bounds.height - box.height)),
              width: w,
              height: box.height,
            });
          }
          cursorX += w + effectiveGap;
        });

        cursorY -= gapY;
      }
    }
  }

  // 遗留无位置键：从画布上方偏左整齐排列，不与已有键重叠
  if (extras.length > 0) {
    let cursorX = marginX;
    let cursorY = 66;
    let lineH = 0;
    for (const idx of extras) {
      const box = boxes[idx];
      if (cursorX + box.width > bounds.width - marginX && cursorX > marginX) {
        cursorX = marginX;
        cursorY += lineH + gapY;
        lineH = 0;
      }
      result.set(idx, {
        x: clamp(cursorX, 0, Math.max(0, bounds.width - box.width)),
        y: clamp(cursorY, 0, Math.max(0, bounds.height - box.height)),
        width: box.width,
        height: box.height,
      });
      cursorX += box.width + gapX;
      lineH = Math.max(lineH, box.height);
    }
  }

  return result;
}

function resolveAllRects(items, bounds) {
  const boxes = items.map(item => computeKeyBox(item, bounds));
  const fallbacks = computeFallbackRects(items, bounds, boxes);

  return items.map((item, index) => {
    const box = boxes[index];
    if (item.position) {
      const pt = projectPlacement(item.position, {width: box.width, height: box.height}, bounds);
      return {x: pt.x, y: pt.y, width: box.width, height: box.height, radius: box.radius};
    }
    const fb = fallbacks.get(index) || {x: 12, y: 60, width: box.width, height: box.height};
    return {x: fb.x, y: fb.y, width: fb.width, height: fb.height, radius: box.radius};
  });
}

// 为新按键找一个不与现有按键完全重合的画布中上空位
function findOpenSpawnRect(box, existingRects, bounds) {
  const baseX = Math.round((bounds.width - box.width) / 2);
  const baseY = Math.round(clamp(bounds.height * 0.38 - box.height / 2, 54, Math.max(54, bounds.height - box.height - 80)));

  const offsets = [
    [0, 0], [24, 18], [-24, 18], [0, -56], [56, 0], [-56, 0],
    [32, 52], [-32, 52], [0, 72], [78, -32], [-78, -32], [44, -64],
  ];

  const overlaps = (x, y) =>
    existingRects.some(
      r =>
        x < r.x + r.width - 8 &&
        x + box.width > r.x + 8 &&
        y < r.y + r.height - 8 &&
        y + box.height > r.y + 8
    );

  for (const [dx, dy] of offsets) {
    const x = clamp(baseX + dx, 8, Math.max(8, bounds.width - box.width - 8));
    const y = clamp(baseY + dy, 48, Math.max(48, bounds.height - box.height - 8));
    if (!overlaps(x, y)) {
      return {x, y, width: box.width, height: box.height};
    }
  }

  return {
    x: clamp(baseX, 0, Math.max(0, bounds.width - box.width)),
    y: clamp(baseY, 0, Math.max(0, bounds.height - box.height)),
    width: box.width,
    height: box.height,
  };
}

// ---------------------------------------------------------------------------
// SVG 图标构造
// ---------------------------------------------------------------------------

function createMouseKeySvg(isLeft) {
  return glyph(isLeft ? 'mouse-left' : 'mouse-right','pad-mouse-ico',20);
}

function createMouseRingTicksSvg(isLeft, isWheel = false) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('pad-mouse-ticks');

  if (isLeft) {
    svg.setAttribute('viewBox', '0 0 100 100');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute(
      'd',
      'M50 5L55 12H45L50 5ZM5 50L12 45V55L5 50ZM95 50L88 45V55L95 50Z'
    );
    path.setAttribute('fill', 'currentColor');
    const south = document.createElementNS(SVG_NS, 'path');
    south.setAttribute('d', 'M50 95L55 88H45L50 95Z');
    south.setAttribute('fill', 'currentColor');
    south.classList.add('pad-mouse-tick-down');
    svg.append(path, south);
  } else {
    svg.setAttribute('viewBox', isWheel ? '0 0 80 148' : '0 0 80 116');
    const up = document.createElementNS(SVG_NS, 'path');
    up.setAttribute('d', 'M40 6L48 16H32L40 6Z');
    up.setAttribute('fill', 'currentColor');
    up.classList.add('pad-mouse-tick-up');

    const down = document.createElementNS(SVG_NS, 'path');
    down.setAttribute('d', isWheel ? 'M40 142L48 132H32Z' : 'M40 110L48 100H32L40 110Z');
    down.setAttribute('fill', 'currentColor');
    down.classList.add('pad-mouse-tick-down');

    const rail = document.createElementNS(SVG_NS, 'path');
    rail.setAttribute('d', 'M40 20V25');
    rail.setAttribute('stroke', 'currentColor');
    rail.setAttribute('stroke-width', '2.2');
    rail.setAttribute('stroke-linecap', 'round');
    rail.setAttribute('opacity', '0.50');

    if (isWheel) svg.append(up, down);
    else svg.append(rail, up, down);
  }
  return svg;
}

function createJoystickTicksSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('pad-joy-ticks');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M50 8L54 14H46L50 8ZM50 92L54 86H46L50 92ZM8 50L14 46V54L8 50ZM92 50L86 46V54L92 50Z'
  );
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

function createJoystickMouseSvg() { return glyph('mouse','pad-joy-mouse-ico',20); }
function createKeyboardKeySvg() { return glyph('kbd','pad-kbd-ico',18); }

// ---------------------------------------------------------------------------
// 连接状态与预览回显
// ---------------------------------------------------------------------------

function normalizeCredentialFields(fields) {
  let list = [];
  if (Array.isArray(fields)) {
    list = fields;
  } else if (fields && typeof fields === 'object') {
    list = Object.keys(fields).filter(key => Boolean(fields[key]));
  }
  const allowed = new Set(ALLOWED_CREDENTIAL_FIELDS);
  const result = [];
  for (const field of list) {
    if (typeof field === 'string' && allowed.has(field) && !result.includes(field)) {
      result.push(field);
    }
  }
  return result.length > 0 ? result : ['password'];
}

function flashPreviewReadout() {
  clearTimeout(previewFlashTimer);
  previewHudPillEl.classList.remove('is-updated');
  requestAnimationFrame(() => {
    if (state.status !== 'preview') return;
    previewHudPillEl.classList.add('is-updated');
    previewFlashTimer = window.setTimeout(() => {
      previewHudPillEl.classList.remove('is-updated');
    }, 320);
  });
}

function stopConnectingTimer() {
  if (connectingTimer) {
    window.clearInterval(connectingTimer);
    connectingTimer = 0;
  }
  connectingStartedAt = 0;
  connectingElapsedSec = 0;
}

function syncConnectingTimer(status) {
  if (status === 'connecting') {
    if (!connectingStartedAt) {
      connectingStartedAt = Date.now();
      connectingElapsedSec = 0;
    }
    if (!connectingTimer) {
      connectingTimer = window.setInterval(() => {
        if (state.status !== 'connecting') {
          stopConnectingTimer();
          return;
        }
        const nextSec = Math.max(0, Math.floor((Date.now() - connectingStartedAt) / 1000));
        if (nextSec !== connectingElapsedSec) {
          connectingElapsedSec = nextSec;
          renderConnectionState();
        }
      }, 1000);
    }
  } else {
    stopConnectingTimer();
  }
}

function onState(next) {
  const status = VALID_STATUSES.has(next?.status) ? next.status : 'error';
  const message = typeof next?.message === 'string' ? next.message : '';
  const fields = status === 'credentials' ? normalizeCredentialFields(next?.fields) : [];

  const prevStatus = state.status;
  const waking = status === 'connecting' && next?.waking === true;
  const wakeChanged = Boolean(state.waking) !== waking;
  const recovering=status==='connected' && next?.recovering===true;
  if (recovering && !state.recovering) releaseJoystick();
  state = {status, message, fields, waking, recovering, occupied: status === 'error' && next?.occupied === true};
  if (wakeChanged) stopConnectingTimer();
  if (status !== prevStatus || wakeChanged) {
    syncConnectingTimer(status);
    if (status !== 'connected' && status !== 'preview') {
      releaseJoystick();
    }
    if (status !== 'connected') {
      relativeSupported = typeof ctl.getRelativeSupport === 'function' ? ctl.getRelativeSupport() : null;
    }
  }
  renderConnectionState();

  if (status === 'preview') {
    flashPreviewReadout();
  } else {
    clearTimeout(previewFlashTimer);
    previewHudPillEl.classList.remove('is-updated');
  }

  if (status === 'credentials') {
    openCredentialDialog(fields, message);
  } else if (credDialog.open) {
    credCloseReason = 'state';
    clearCredentialInputs();
    credDialog.close('state');
  }
}

function setPillVariant(btn, variant) {
  btn.classList.remove('pill-primary', 'pill-surface', 'pill-ghost', 'pill-danger-subtle');
  btn.classList.add(variant);
}

function updateTopbarStatusLabel() {
  if (isBatchAdjusting()) {
    statusLabelEl.textContent = `统一调整 · ${batchState.targetIndices.length} 键`;
    return;
  }
  if (isEditing) {
    statusLabelEl.textContent = '布局编辑';
    return;
  }
  switch (state.status) {
    case 'idle': statusLabelEl.textContent = '待连接'; break;
    case 'connecting': statusLabelEl.textContent = '连接中'; break;
    case 'connected': statusLabelEl.textContent = state.recovering ? '恢复中' : '已连接'; break;
    case 'credentials': statusLabelEl.textContent = '需验证'; break;
    case 'disconnected': statusLabelEl.textContent = '已断开'; break;
    case 'error': statusLabelEl.textContent = state.occupied ? '会话占用' : '连接失败'; break;
    case 'preview': statusLabelEl.textContent = '离线试键'; break;
  }
}

function renderConnectionState() {
  const {status, message} = state;
  appEl.dataset.status = status;

  const isPreview = status === 'preview';
  const connected = status === 'connected';
  const inputEnabled = canSendInput();

  updateTopbarStatusLabel();

  // preview 模式严格隐藏并禁用连接按钮；编辑态也暂时隐藏以保持顶栏极简
  connBtn.hidden = isPreview || isEditing;
  connBtn.disabled = isPreview || isEditing;

  switch (status) {
    case 'idle':
      connBtn.textContent = '连接';
      setPillVariant(connBtn, 'pill-primary');
      connBtn.dataset.action = 'connect';
      break;
    case 'connecting':
      connBtn.textContent = '取消';
      setPillVariant(connBtn, 'pill-surface');
      connBtn.dataset.action = 'disconnect';
      break;
    case 'connected':
      connBtn.replaceChildren(glyph('power'), '断开');
      setPillVariant(connBtn, 'pill-surface');
      connBtn.dataset.action = 'disconnect';
      break;
    case 'credentials':
      connBtn.textContent = '断开';
      setPillVariant(connBtn, 'pill-surface');
      connBtn.dataset.action = 'disconnect';
      break;
    case 'disconnected':
      connBtn.textContent = '重连';
      setPillVariant(connBtn, 'pill-primary');
      connBtn.dataset.action = 'connect';
      break;
    case 'error':
      connBtn.textContent = '重试';
      setPillVariant(connBtn, 'pill-primary');
      connBtn.dataset.action = 'connect';
      break;
    case 'preview':
      connBtn.dataset.action = '';
      break;
  }

  // 离线试键回显 HUD
  previewHudEl.hidden = !isPreview;
  if (isPreview) {
    previewReadoutEl.textContent = message || '点一个常用键，在这里核对组合键。';
  }

  // 联网加载 / 久候 / 失败 / 待连接遮罩（已连接、离线试键、或正在布局编辑时隐藏，绝不阻挡 2D 摆放）
  const showStateCard = !connected && !isPreview && !isEditing;
  stageOverlayEl.hidden = !showStateCard;
  if (showStateCard) {
    const isBooting = appEl.dataset.fdlBooting === 'true' && status === 'idle';
    const elapsed = status === 'connecting'
      ? Math.max(connectingElapsedSec, connectingStartedAt ? Math.floor((Date.now() - connectingStartedAt) / 1000) : 0)
      : 0;
    const waitLevel = status === 'connecting' && !state.waking
      ? (elapsed >= CONNECT_EXTENDED_WAIT_SEC ? 'extended' : elapsed >= CONNECT_LONG_WAIT_SEC ? 'long' : 'normal')
      : 'normal';

    stageOverlayEl.dataset.waitLevel = waitLevel;
    overlayActionsEl.hidden = isBooting;
    overlayPrimaryBtn.hidden = isBooting;
    overlayPrimaryBtn.disabled = false;
    overlaySecondaryBtn.hidden = true;
    overlaySecondaryBtn.disabled = false;
    overlayErrorBoxEl.hidden = true;
    overlayErrorBoxEl.textContent = '';
    overlayWaitPanelEl.hidden = true;
    overlayElapsedEl.hidden = !(status === 'connecting' && elapsed >= 2);
    if (status === 'connecting' && elapsed >= 2) {
      overlayElapsedEl.textContent = `已等待 ${elapsed} 秒`;
    }
    overlayLayoutBtn.hidden = isBooting || status === 'connecting' || status === 'credentials';

    if (isBooting) {
      overlayTitleEl.textContent = '正在准备直连工作台';
      overlayMessageEl.textContent = message || '正在读取本地配对状态与画面配置…';
    } else {
      switch (status) {
        case 'idle':
          overlayTitleEl.textContent = '待连接';
          overlayMessageEl.textContent = message || '点击下方按钮连接远程桌面';
          overlayPrimaryBtn.textContent = '连接电脑';
          setPillVariant(overlayPrimaryBtn, 'pill-primary');
          overlayPrimaryBtn.dataset.action = 'connect';
          break;
        case 'connecting':
          if (state.waking) {
            overlayTitleEl.textContent = '等待电脑上线';
          } else if (waitLevel === 'extended') {
            overlayTitleEl.textContent = '仍在等待电脑响应';
            overlayWaitTitleEl.textContent = `已等待 ${elapsed} 秒 · 仍可继续等待或重新发起`;
            overlayWaitPanelEl.hidden = false;
            overlaySecondaryBtn.textContent = '重新发起连接';
            setPillVariant(overlaySecondaryBtn, 'pill-primary');
            overlaySecondaryBtn.dataset.action = 'reconnect';
            overlaySecondaryBtn.hidden = false;
          } else if (waitLevel === 'long') {
            overlayTitleEl.textContent = '连接耗时较长';
            overlayWaitTitleEl.textContent = `已等待 ${elapsed} 秒 · 正在继续尝试建立直连`;
            overlayWaitPanelEl.hidden = false;
            overlaySecondaryBtn.textContent = '重新发起连接';
            setPillVariant(overlaySecondaryBtn, 'pill-primary');
            overlaySecondaryBtn.dataset.action = 'reconnect';
            overlaySecondaryBtn.hidden = false;
          } else {
            overlayTitleEl.textContent = '正在连接电脑';
          }
          overlayMessageEl.textContent = message || '正在建立远程桌面连接…';
          overlayPrimaryBtn.textContent = state.waking ? '停止等待' : '取消连接';
          setPillVariant(overlayPrimaryBtn, 'pill-surface');
          overlayPrimaryBtn.dataset.action = 'disconnect';
          break;
        case 'credentials':
          overlayTitleEl.textContent = '需要验证';
          overlayMessageEl.textContent = message || '请输入远程桌面验证凭据';
          overlayPrimaryBtn.textContent = '输入凭据';
          setPillVariant(overlayPrimaryBtn, 'pill-primary');
          overlayPrimaryBtn.dataset.action = 'open-credentials';
          overlaySecondaryBtn.textContent = '断开连接';
          setPillVariant(overlaySecondaryBtn, 'pill-surface');
          overlaySecondaryBtn.dataset.action = 'disconnect';
          overlaySecondaryBtn.hidden = false;
          break;
        case 'disconnected':
          overlayTitleEl.textContent = '已断开连接';
          overlayMessageEl.textContent = message || '远程桌面连接已断开，需手动重新连接';
          overlayPrimaryBtn.textContent = '重新连接';
          setPillVariant(overlayPrimaryBtn, 'pill-primary');
          overlayPrimaryBtn.dataset.action = 'connect';
          break;
        case 'error':
          overlayTitleEl.textContent = state.occupied ? '电脑已有连接' : '连接未能建立';
          overlayMessageEl.textContent = state.occupied ? '为保护现有操作，已保留原会话' : '可确认电脑与网络状态后重试连接';
          overlayErrorBoxEl.textContent = message || '连接出现错误，请检查网络与电脑端后重试';
          overlayErrorBoxEl.hidden = false;
          overlayPrimaryBtn.textContent = '重试连接';
          setPillVariant(overlayPrimaryBtn, 'pill-primary');
          overlayPrimaryBtn.dataset.action = 'connect';
          break;
      }
    }
  } else {
    stageOverlayEl.dataset.waitLevel = 'normal';
  }

  // 同步主机相对移动能力状态（防止首包早于 connected 到达时漏标旧主机提示）
  if (typeof ctl.getRelativeSupport === 'function') {
    relativeSupported = ctl.getRelativeSupport();
  }

  // 更新使用态按键可点击状态及旧主机摇杆状态徽章
  for (const node of renderedNodes) {
    if (!isEditing) {
      const btn = node.querySelector('.pad-btn');
      if (btn) btn.disabled = !inputEnabled;
    }
    if (node.dataset.kind === 'touchpad') {
      const relUnsupported = state.status === 'connected' && relativeSupported === false;
      node.dataset.relUnsupported = String(relUnsupported);
      const badgeEl = node.querySelector('.pad-joy-badge');
      const idx = Number(node.dataset.index);
      if (badgeEl && layout[idx]) {
        badgeEl.textContent = relUnsupported ? '需更新电脑' : layout[idx].label;
      }
    }
  }
}

function handleConnectionAction(action) {
  if (state.status === 'preview') return;
  if (action === 'connect') {
    window.clearTimeout(reconnectTimer);
    ctl.connect();
  } else if (action === 'disconnect') {
    window.clearTimeout(reconnectTimer);
    ctl.disconnect();
  } else if (action === 'reconnect') {
    window.clearTimeout(reconnectTimer);
    Promise.resolve(ctl.disconnect()).catch(() => {}).finally(() => {
      reconnectTimer = window.setTimeout(() => {
        if (state.status !== 'connected' && state.status !== 'connecting') {
          ctl.connect();
        }
      }, 80);
    });
  } else if (action === 'open-credentials' && state.status === 'credentials') {
    openCredentialDialog(state.fields, state.message);
  }
}

window.addEventListener('folddesk:boot-change', () => renderConnectionState());

connBtn.addEventListener('click', () => handleConnectionAction(connBtn.dataset.action));
overlayPrimaryBtn.addEventListener('click', () => handleConnectionAction(overlayPrimaryBtn.dataset.action));
overlaySecondaryBtn.addEventListener('click', () => handleConnectionAction(overlaySecondaryBtn.dataset.action));
overlayLayoutBtn.addEventListener('click', () => setEditingMode(true));

// ---------------------------------------------------------------------------
// 凭据弹窗（严格遵循不缓存、退出清空）
// ---------------------------------------------------------------------------

function showCredError(text) {
  if (!text) {
    credErrorEl.hidden = true;
    credErrorEl.textContent = '';
    return;
  }
  credErrorEl.textContent = text;
  credErrorEl.hidden = false;
}

function clearCredentialInputs() {
  const inputs = credFieldsEl.querySelectorAll('input');
  for (const input of inputs) {
    input.value = '';
    if (input.dataset.field === 'password') input.type = 'password';
  }
  credFieldsEl.replaceChildren();
  activeCredFields = [];
  showCredError('');
}

function openCredentialDialog(fields, message) {
  const normalized = normalizeCredentialFields(fields);
  if (!credDialog.open) {
    credReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }

  clearCredentialInputs();
  activeCredFields = normalized;
  credDescEl.textContent = message || '输入远程桌面所需的验证信息';

  let firstInput = null;
  for (const fieldName of normalized) {
    const meta = CREDENTIAL_FIELD_META[fieldName];
    if (!meta) continue;

    const group = document.createElement('div');
    group.className = 'field-group';

    const inputId = 'cred-input-' + fieldName;
    const label = document.createElement('label');
    label.className = 'field-label';
    label.htmlFor = inputId;
    label.textContent = meta.label;
    group.append(label);

    const input = document.createElement('input');
    input.id = inputId;
    input.className = 'text-input';
    input.type = meta.type;
    input.name = fieldName;
    input.dataset.field = fieldName;
    input.placeholder = meta.placeholder;
    input.required = true;
    input.autocomplete = 'off';
    input.autocapitalize = 'off';
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;

    if (!firstInput) firstInput = input;

    if (fieldName === 'password') {
      const row = document.createElement('div');
      row.className = 'password-row';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'pill-btn pill-surface btn-toggle-secret';
      toggleBtn.textContent = '显示';
      toggleBtn.setAttribute('aria-pressed', 'false');
      toggleBtn.setAttribute('aria-label', '显示密码');
      toggleBtn.addEventListener('click', () => {
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        toggleBtn.textContent = showing ? '显示' : '隐藏';
        toggleBtn.setAttribute('aria-pressed', String(!showing));
        toggleBtn.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
      });

      row.append(input, toggleBtn);
      group.append(row);
    } else {
      group.append(input);
    }

    credFieldsEl.append(group);
  }

  credCloseReason = null;
  if (!credDialog.open) credDialog.showModal();
  firstInput?.focus();
}

credForm.addEventListener('submit', event => {
  event.preventDefault();
  showCredError('');

  const payload = {};
  for (const fieldName of activeCredFields) {
    const meta = CREDENTIAL_FIELD_META[fieldName];
    const input = credFieldsEl.querySelector(`input[data-field="${fieldName}"]`);
    if (!input || !meta) continue;
    const rawValue = input.value;
    const value = meta.trim ? rawValue.trim() : rawValue;
    if (!value) {
      showCredError(meta.emptyMessage);
      input.focus();
      return;
    }
    payload[fieldName] = value;
  }

  credCloseReason = 'submit';
  let accepted = false;
  try {
    accepted = ctl.credential(payload) !== false;
  } finally {
    for (const key of Object.keys(payload)) payload[key] = '';
  }

  if (!accepted && state.status === 'credentials') {
    credCloseReason = null;
    showCredError('验证未通过，请确认后重新输入');
    return;
  }

  clearCredentialInputs();
  if (credDialog.open) credDialog.close('submit');
});

credCancelBtn.addEventListener('click', () => {
  credCloseReason = 'cancel';
  credDialog.close('cancel');
});

credDialog.addEventListener('cancel', () => {
  credCloseReason = 'cancel';
});

credDialog.addEventListener('close', () => {
  const reason = credCloseReason;
  credCloseReason = null;
  clearCredentialInputs();
  if (reason !== 'submit' && reason !== 'state' && state.status === 'credentials') {
    ctl.disconnect();
  }
  const returnTarget = credReturnFocus;
  credReturnFocus = null;
  restoreFocus(returnTarget, connBtn);
});

window.addEventListener('pagehide', clearCredentialInputs);

// ---------------------------------------------------------------------------
// 画面方向切换 & 按键显隐
// ---------------------------------------------------------------------------

const rotateScreen=document.createElement('button');
rotateScreen.type='button';
rotateScreen.className='pill-btn fd-rotate';
rotateScreen.id='fd-rotate';
rotateScreen.addEventListener('click',()=>selectOrientation(appEl.dataset.orientation==='landscape'?'portrait':'landscape'));
orientPortraitBtn.parentNode.after(rotateScreen);

function syncOrientationUI(mode) {
  const normalized = mode === 'landscape' ? 'landscape' : 'portrait';
  const isPortrait = normalized === 'portrait';
  appEl.dataset.orientation = normalized;
  rotateScreen.setAttribute('aria-label',isPortrait?'切换横屏':'切换竖屏');
  rotateScreen.title=rotateScreen.getAttribute('aria-label');
  rotateScreen.replaceChildren(glyph(normalized));
  orientPortraitBtn.setAttribute('aria-pressed', String(isPortrait));
  orientLandscapeBtn.setAttribute('aria-pressed', String(!isPortrait));
}

function selectOrientation(mode) {
  if (appEl.dataset.orientation === mode) return;
  try {
    ctl.setOrientation(mode);
    syncOrientationUI(mode);
    window.dispatchEvent(new CustomEvent('folddesk:orientation', {detail: {mode}}));
    announce(mode === 'portrait' ? '已切换为竖屏方向' : '已切换为横屏方向');
    scheduleReproject();
  } catch (error) {
    showToast(error?.message || '方向切换失败', true);
  }
}

orientPortraitBtn.addEventListener('click', () => selectOrientation('portrait'));
orientLandscapeBtn.addEventListener('click', () => selectOrientation('landscape'));
// Switching axes during composition must not move focus to the toolbar.
for (const button of [orientPortraitBtn, orientLandscapeBtn, rotateScreen]) {
  button.addEventListener('mousedown', event => {
    if (document.activeElement?.id === 'fdl-ime-textarea') event.preventDefault();
  });
}

function setKeysHidden(nextHidden) {
  keysHidden = Boolean(nextHidden);
  if (keysHidden) {extraKeys(false);if(transientJoy)toggleJoy(false);}
  keyOverlayEl.inert = keysHidden;
  appEl.dataset.keysHidden = String(keysHidden);
  toggleKeysBtn.setAttribute('aria-pressed', String(keysHidden));
  toggleKeysLabelEl.textContent = keysHidden ? '按键' : '隐藏';
  toggleKeysBtn.setAttribute('aria-label', keysHidden ? '显示画面悬浮按键' : '暂时隐藏画面悬浮按键');
  announce(keysHidden ? '已隐藏悬浮按键，整屏透传触控' : '已显示画面悬浮按键');
}

toggleKeysBtn.addEventListener('click', () => {
  setKeysHidden(!keysHidden);
  flag('FoldDesk.hideKeys',keysHidden);
});

// ---------------------------------------------------------------------------
// 布局持久化
// ---------------------------------------------------------------------------

function getScreenActionCounts() {
  let touchpadCount = 0;
  let keyboardCount = 0;
  for (const item of layout) {
    if (isTouchpadKey(item.keys)) touchpadCount += 1;
    else if (isVirtualKeyboardKey(item.keys)) keyboardCount += 1;
  }
  return {touchpadCount, keyboardCount};
}

function updateActionDiscoveryUI() {
  const {touchpadCount, keyboardCount} = getScreenActionCounts();
  const hasTouchpad = touchpadCount > 0;
  const hasKeyboard = keyboardCount > 0;

  if (tabActionDotEl) {
    tabActionDotEl.hidden = hasTouchpad && hasKeyboard;
  }

  if (editHintTextEl) {
    if (!hasTouchpad && !hasKeyboard) {
      editHintTextEl.textContent = '可拖动此栏 · 点「添加」放鼠标和键盘';
    } else if (!hasTouchpad) {
      editHintTextEl.textContent = '可拖动此栏 · 点「添加」放鼠标摇杆';
    } else if (!hasKeyboard) {
      editHintTextEl.textContent = '可拖动此栏 · 点「添加」放键盘';
    } else {
      editHintTextEl.textContent = '拖动任意键摆放 · 可拖走此栏';
    }
  }

  if (actionTouchpadStatusEl) {
    actionTouchpadStatusEl.textContent = hasTouchpad ? `已放 ${touchpadCount} 个` : '未加入';
    actionTouchpadStatusEl.dataset.placed = String(hasTouchpad);
  }
  if (actionKeyboardStatusEl) {
    actionKeyboardStatusEl.textContent = hasKeyboard ? `已放 ${keyboardCount} 个` : '未加入';
    actionKeyboardStatusEl.dataset.placed = String(hasKeyboard);
  }
  const recordCount = layout.filter(item => item.keys[0] === 'DesktopRecord').length;
  const recordStatus = document.getElementById('action-record-status');
  recordStatus.textContent = recordCount ? '已放 ' + recordCount + ' 个' : '未加入';
  recordStatus.dataset.placed = String(recordCount > 0);
  const imageCount = layout.filter(item => item.keys[0] === 'PhoneImage').length;
  const imageStatus = document.getElementById('action-image-status');
  imageStatus.textContent = imageCount ? '已放 ' + imageCount + ' 个' : '未加入';
  imageStatus.dataset.placed = String(imageCount > 0);
  if (actionPairBlockEl) {
    const isEdit = editingKeyIndex >= 0 && editingKeyIndex < layout.length;
    actionPairBlockEl.hidden = isEdit || (hasTouchpad && hasKeyboard);
  }
}

function notifyLayoutPresence() {
  const {touchpadCount, keyboardCount} = getScreenActionCounts();
  updateActionDiscoveryUI();
  window.dispatchEvent(new CustomEvent('folddesk:layout-change', {
    detail: {
      hasTouchpad: touchpadCount > 0,
      hasKeyboard: keyboardCount > 0,
      hasWheel: layout.some(it => it.keys[0] === 'MouseWheel'),
      hasRight: layout.some(it => it.keys[0] === 'MouseRight'),
      touchpadCount,
      keyboardCount,
      count: layout.length,
    },
  }));
}

function persistLayout(nextLayout, {throwOnError = false, rerender = true} = {}) {
  try {
    const saved = ctl.saveLayout(nextLayout);
    layout = cloneLayout(Array.isArray(saved) ? saved : nextLayout);
    inspectorDirty = false;
    notifyLayoutPresence();
    if (rerender) renderOverlay();
    return true;
  } catch (error) {
    if (throwOnError) throw error;
    showToast(error?.message || '保存按键布局失败', true);
    if (rerender) renderOverlay();
    return false;
  }
}

function flushInspectorIfDirty() {
  if (!inspectorDirty) return;
  inspectorDirty = false;
  persistLayout(cloneLayout(layout), {rerender: false});
}

// ---------------------------------------------------------------------------
// 二维画面浮层渲染（完整支持任意位置、大小 24~180px、透明度 0~1）
// ---------------------------------------------------------------------------

// All copies share one native recorder. Never write the live label into a saved layout.
let recordPhase = 'idle';
function showRecordPhase(node, item) {
  const phase = isEditing ? 'idle' : recordPhase;
  const live = phase === 'recording';
  const busy = phase === 'starting' || phase === 'saving' || phase === 'armed';
  node.dataset.recordPhase = phase;
  const btn = node.querySelector('.pad-btn');
  btn.setAttribute('aria-pressed', String(live));
  btn.setAttribute('aria-busy', String(busy));
  btn.title = live ? '停止并保存桌面录制' : phase === 'armed' ? '等待首帧，点按可取消'
    : busy ? (phase === 'starting' ? '正在准备录制' : '正在保存录制') : '开始录制电脑画面';
  btn.setAttribute('aria-label', item.label + '，' + btn.title);
  node.querySelector('.pad-label').textContent = live ? '停止' : busy ? (phase === 'saving' ? '保存' : '准备') : item.label;
}
window.addEventListener('folddesk:record-state', ev => {
  recordPhase = ev.detail;
  renderedNodes.forEach((node, i) => {
    if (node?.dataset.kind === 'record' && layout[i]) showRecordPhase(node, layout[i]);
  });
});

function applyNodeVisualStyle(node, item, rect, index) {
  const opacity = getEffectiveOpacity(item);
  const lowOpacity = opacity < LOW_OPACITY_THRESHOLD;
  const pct = Math.round(opacity * 100);
  const {labelFs, chordFs} = computeOpticalFontSizes(item, rect);

  node.style.setProperty('--x', `${rect.x}px`);
  node.style.setProperty('--y', `${rect.y}px`);
  node.style.setProperty('--key-w', `${rect.width}px`);
  node.style.setProperty('--key-h', `${rect.height}px`);
  node.style.setProperty('--key-r', `${rect.radius}px`);
  node.style.setProperty('--key-opacity', String(opacity));
  node.style.setProperty('--label-fs', `${labelFs}px`);
  node.style.setProperty('--chord-fs', `${chordFs}px`);

  const kind = getKeyKind(item);
  node.dataset.index = String(index);
  node.dataset.kind = kind;
  if (kind === 'record') showRecordPhase(node, item);
  if (kind === 'mouse') {
    node.dataset.mouseSide = item.keys[0] === 'MouseLeft' ? 'left' : item.keys[0] === 'MouseWheel' ? 'wheel' : 'right';
    if (item.keys[0] === 'MouseRight') {
      const split = layout.some(k => k.keys[0] === 'MouseWheel');
      node.toggleAttribute('data-click-only', split);
      node.querySelector('.pad-btn')?.setAttribute('aria-label', item.label + (split ? '，轻点打开右键菜单' : '，轻点右键，上下滑动滚页'));
    }
    node.style.setProperty('--touch-pad-x', Math.max(0, (44 - rect.width) / 2) + 'px');
    node.style.setProperty('--touch-pad-y', Math.max(0, (44 - rect.height) / 2) + 'px');
    const mouseBadge = node.querySelector('.pad-mouse-badge');
    if (mouseBadge) mouseBadge.textContent = item.label;
  } else {
    delete node.dataset.mouseSide;
  }
  node.dataset.compactCap = String(kind === 'mouse'
    ? rect.width < 35 || rect.height < 48 : rect.width < 46 || rect.height < 36);
  node.dataset.compactSub = String(rect.width < 78 || rect.height < 78);
  node.dataset.lowOpacity = String(lowOpacity);
  node.dataset.selected = String(isEditing && !isBatchAdjusting() && index === selectedIndex);
  if (kind === 'keyboard') {
    node.dataset.actionActive = String(imeActive);
  } else {
    delete node.dataset.actionActive;
  }
  if (kind === 'touchpad') {
    const relUnsupported = state.status === 'connected' && relativeSupported === false;
    node.dataset.relUnsupported = String(relUnsupported);
    const badgeEl = node.querySelector('.pad-joy-badge');
    if (badgeEl) {
      badgeEl.textContent = relUnsupported ? '需更新电脑' : item.label;
    }
  } else {
    delete node.dataset.relUnsupported;
  }
  if (isBatchAdjusting()) {
    node.dataset.batchTarget = String(batchState.targetSet.has(index));
  } else {
    delete node.dataset.batchTarget;
  }
  node.classList.toggle('is-beacon', beaconIndices.has(index));

  const chordEl = node.querySelector('.pad-chord');
  if (chordEl) {
    if (kind === 'keyboard') {
      chordEl.textContent = '输入法';
    } else {
      const innerW = Math.max(16, rect.width - clamp(rect.width * 0.08, 3, 12) * 2);
      const display = formatDisplayChord(item.keys, innerW);
      chordEl.textContent = display.text;
    }
  }

  const ghostTag = node.querySelector('.pad-ghost-tag');
  if (ghostTag) {
    ghostTag.textContent = pct === 0 ? `${item.label} · 0% 不可见` : `${item.label} · 不透明 ${pct}%`;
  }
}

function buildKeyNode(item, rect, index) {
  const wrapper = document.createElement('div');
  wrapper.className = 'pad-item';
  wrapper.dataset.index = String(index);
  if (item.hidden === true) {
    wrapper.hidden = true;
  }

  // 编辑态扩大热区，确保 24px 极小按键同样可用手指精准抓取
  const hitSlop = document.createElement('div');
  hitSlop.className = 'pad-hit-slop';
  hitSlop.setAttribute('aria-hidden', 'true');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'pad-btn';
  btn.dataset.index = String(index);

  const kind = getKeyKind(item);
  const chordText = formatChord(item.keys, '+');
  const mouseFlag = isMouseKey(item.keys);
  const touchpadFlag = kind === 'touchpad';
  const keyboardFlag = kind === 'keyboard';
  const imageFlag = kind === 'image';
  const recordFlag = kind === 'record';
  const ariaChord = imageFlag ? '发送图片或视频到电脑' : touchpadFlag
    ? '圆形摇杆，相对移动电脑光标'
    : keyboardFlag
      ? '打开或关闭系统中文输入法与组合键'
      : item.keys[0] === 'MouseLeft'
        ? '鼠标左键，轻点单击或双击，按住可拖拽'
        : item.keys[0] === 'MouseRight'
          ? '鼠标右键，轻点单击，按住上下滑动滚轮'
          : item.keys[0] === 'MouseWheel'
            ? '上下滑动滚页，轻点上端或下端滚动一格'
            : (chordText ? `组合键 ${chordText}` : '');
  btn.title = touchpadFlag || keyboardFlag || imageFlag || recordFlag
    ? `${item.label}（${formatItemBindingLabel(item.keys)}）`
    : (chordText && chordText !== item.label ? `${item.label}（${formatChord(item.keys, ' + ')}）` : item.label);
  btn.setAttribute(
    'aria-label',
    ariaChord && ariaChord !== item.label ? `${item.label}，${ariaChord}` : item.label
  );
  btn.disabled = !isEditing && !canSendInput();

  // 按键可视化本体（严格承载用户透明度 0~1）
  const visual = document.createElement('div');
  visual.className = 'pad-visual';

  if (touchpadFlag) {
    const well = document.createElement('div');
    well.className = 'pad-joy-well';
    well.setAttribute('aria-hidden', 'true');

    const deadzone = document.createElement('div');
    deadzone.className = 'pad-joy-deadzone';
    deadzone.setAttribute('aria-hidden', 'true');

    const knob = document.createElement('div');
    knob.className = 'pad-joy-knob';
    knob.setAttribute('aria-hidden', 'true');
    knob.append(createJoystickMouseSvg());

    const badge = document.createElement('span');
    badge.className = 'pad-joy-badge';
    badge.textContent = item.label;

    visual.append(well, deadzone, createJoystickTicksSvg(), knob, badge);
  } else if (mouseFlag) {
    const isLeft = item.keys[0] === 'MouseLeft';
    const well = document.createElement('div');
    well.className = 'pad-mouse-well';
    well.setAttribute('aria-hidden', 'true');

    const puck = document.createElement('div');
    puck.className = 'pad-mouse-puck';
    puck.setAttribute('aria-hidden', 'true');
    if (item.keys[0] === 'MouseWheel') {
      puck.append(glyph('ribs','pad-wheel-ribs',20));
    } else puck.append(createMouseKeySvg(isLeft));

    const badge = document.createElement('span');
    badge.className = 'pad-mouse-badge pad-label';
    badge.textContent = item.label;

    visual.append(well, createMouseRingTicksSvg(isLeft, item.keys[0] === 'MouseWheel'), puck, badge);
  } else {
    const mainRow = document.createElement('div');
    mainRow.className = 'pad-main';

    if (keyboardFlag) {
      mainRow.append(createKeyboardKeySvg());
    } else if (imageFlag || recordFlag) {
      const icon = document.getElementById(recordFlag ? 'record-glyph' : 'image-glyph').cloneNode(true);
      icon.removeAttribute('id');
      icon.setAttribute('class','pad-kbd-ico fd-icon');
      mainRow.append(icon);
    }

    const labelEl = document.createElement('span');
    labelEl.className = 'pad-label';
    const arrowAngle = {ArrowUp: 0, ArrowRight: 90, ArrowDown: 180, ArrowLeft: 270}[item.keys[0]];
    if (kind === 'arrow' && /^[↑↓←→]$/.test(item.label) && arrowAngle !== undefined) {
      const arrow = glyph('up','pad-arrow-glyph',20);
      arrow.style.transform = 'rotate(' + arrowAngle + 'deg)';
      labelEl.append(arrow);
    } else labelEl.textContent = item.label;
    mainRow.append(labelEl);

    if (keyboardFlag) {
      const dot = document.createElement('span');
      dot.className = 'pad-kbd-dot';
      dot.setAttribute('aria-hidden', 'true');
      mainRow.append(dot);
    }

    visual.append(mainRow);

    // 辅助角标（键盘动作展示“输入法”；组合键避免与主名称重复）
    if (keyboardFlag) {
      const chordEl = document.createElement('span');
      chordEl.className = 'pad-chord';
      chordEl.textContent = '输入法';
      visual.append(chordEl);
    } else if (
      !mouseFlag && !imageFlag && !recordFlag &&
      !isArrowKey(item.keys) &&
      chordText &&
      chordText.toLowerCase() !== item.label.trim().toLowerCase()
    ) {
      const chordEl = document.createElement('span');
      chordEl.className = 'pad-chord';
      chordEl.textContent = chordText;
      visual.append(chordEl);
    }
  }

  btn.append(visual);

  // 编辑态独立线框层（不受 --key-opacity 影响，0% 全透明键同样清晰可见可选中）
  const editFrame = document.createElement('div');
  editFrame.className = 'pad-edit-frame';
  editFrame.setAttribute('aria-hidden', 'true');

  const ghostTag = document.createElement('span');
  ghostTag.className = 'pad-ghost-tag';
  editFrame.append(ghostTag);

  // 单键画布手势仅用于二维移动（不含四角拖拉缩放手柄；尺寸与不透明度通过单键/整组控制台显式调节）
  wrapper.append(hitSlop, btn, editFrame);
  applyNodeVisualStyle(wrapper, item, rect, index);
  return wrapper;
}

// Compact only the unmodified factory preset. The saved layout, edited keys,
// and native hold/release handlers always keep their original indices.
const toolRail=document.createElement('div');
toolRail.className='fd-rail';
toolRail.setAttribute('role','group');
toolRail.setAttribute('aria-label','快捷操作');
function railButton(icon,label) {
  const button=document.createElement('button');
  button.type='button';
  button.title=label;
  button.setAttribute('aria-label',label);
  button.append(glyph(icon,'',18));
  toolRail.append(button);
  return button;
}
const railPointer=railButton('pointer','直接触控');
const railJoy=railButton('joy','显示摇杆');
const railKeyboard=railButton('kbd','键盘输入');
const railMore=railButton('more','更多快捷键');
const gridMore=document.createElement('button');
gridMore.className='fd-grid-more';
gridMore.type='button';
gridMore.textContent='更多';
let transientJoy=null;
function toggleJoy(on) {
  if(!on)releaseJoystick();
  if(on && !transientJoy) {
    transientJoy=buildKeyNode({keys:['MouseMove'],label:'摇杆',size:90},
      {width:90,height:90,x:68,y:0,radius:45},-1);
    transientJoy.classList.add('fd-session-joy');
    transientJoy.querySelector('button').tabIndex=-1;
    keyOverlayEl.append(transientJoy);
  }
  if(transientJoy) transientJoy.hidden=!on;
  railJoy.setAttribute('aria-pressed',String(on));
  railPointer.setAttribute('aria-pressed',String(!on));
}
function extraKeys(on) {
  keyOverlayEl.toggleAttribute('data-extra',on);
  railMore.setAttribute('aria-expanded',String(on));
  gridMore.setAttribute('aria-expanded',String(on));
  gridMore.textContent=on?'收起':'更多';
}
railMore.onclick=gridMore.onclick=()=>{
  extraKeys(!keyOverlayEl.hasAttribute('data-extra'));
  flag('FoldDesk.extraKeys',keyOverlayEl.hasAttribute('data-extra'));
};
railPointer.onclick=()=>toggleJoy(false);
railJoy.onclick=()=>toggleJoy(!transientJoy || transientJoy.hidden);
railKeyboard.onclick=()=>{ if(canSendInput())ctl.toggleKeyboard?.(railKeyboard); };
function stockKeys() {
  return layout.length===DEFAULT_SLOT_MAP.size && new Set(layout.map(itemSignature)).size===layout.length &&
    layout.every(k=>!k.position && k.size==null && !k.hidden && k.opacity==null && DEFAULT_SLOT_MAP.has(itemSignature(k)));
}
function arrangeStock(bounds) {
  const stock=stockKeys() && !isEditing;
  keyOverlayEl.toggleAttribute('data-stock',stock);
  if (!stock) return;
  const wide=bounds.width>=600;
  const core=wide?['复制','粘贴','撤销','全选','截图','Esc','退格','Enter']:['复制','粘贴','撤销','全选','Esc','退格','Enter'];
  const spare=wide?['空格','Del','任务管理器']:['截图','空格','Del','任务管理器'];
  const dx=72,dy=44,x=Math.max(2,Math.round((bounds.width-280)/2));
  const y=Math.max(0,bounds.height-80-(bounds.height<380?8:14));
  gridMore.style.left=(x+3*dx)+'px';
  gridMore.style.top=(y+dy)+'px';
  layout.forEach(({label},i)=>{
    const index=core.indexOf(label);
    const n=index<0?spare.indexOf(label):index;
    const extra=index<0;
    const r={x:x+n%4*dx+(extra&&wide?32:0),y:extra?y-dy:y+Math.floor(n/4)*dy,
      width:extra&&label==='任务管理器'&&wide?72:64,height:36,radius:10};
    renderedRects[i]=r;
    const node=renderedNodes[i];
    node.classList.toggle('fd-extra-key',extra);
    applyNodeVisualStyle(node,layout[i],r,i);
  });
}
function renderOverlay() {
  const bounds = getOverlayBounds();
  lastRenderedBounds = {width: bounds.width, height: bounds.height};
  renderedRects = resolveAllRects(layout, bounds);
  renderedNodes = [];

  const fragment = document.createDocumentFragment();
  layout.forEach((item, index) => {
    const node = buildKeyNode(item, renderedRects[index], index);
    renderedNodes.push(node);
    fragment.append(node);
  });

  if(transientJoy)releaseJoystick();
  transientJoy=null;
  keyOverlayEl.replaceChildren(fragment,toolRail,gridMore);
  extraKeys(!isEditing && !keysHidden && flag('FoldDesk.extraKeys'));
  railPointer.setAttribute('aria-pressed','true');
  railJoy.setAttribute('aria-pressed','false');
  arrangeStock(bounds);

  const isEmpty = layout.length === 0;
  emptyStageHintEl.hidden = !(isEmpty && (isEditing || state.status === 'preview' || state.status === 'connected'));

  syncEditChrome();

  // 若顶栏按钮切换引起画布尺寸在同帧变化，立即同步重投，避免跨帧几何错位
  const settledBounds = getOverlayBounds();
  if (
    Math.abs(settledBounds.width - bounds.width) > 0.5 ||
    Math.abs(settledBounds.height - bounds.height) > 0.5
  ) {
    reprojectOverlay();
  }
}

function reprojectOverlay() {
  if (renderedNodes.length !== layout.length) {
    renderOverlay();
    return;
  }
  const bounds = getOverlayBounds();
  lastRenderedBounds = {width: bounds.width, height: bounds.height};
  renderedRects = resolveAllRects(layout, bounds);
  layout.forEach((item, index) => {
    const node = renderedNodes[index];
    if (!node) return;
    applyNodeVisualStyle(node, item, renderedRects[index], index);
  });
  arrangeStock(bounds);
  if (isBatchAdjusting()) {
    refreshBatchMetricsForViewport(bounds);
    syncBatchPanelUI();
    updateBatchHullUI();
  } else {
    updateInspectorDockPosition();
    projectDockPosition();
  }
}

// Only the video shrinks to fit above the IME. Keep the controls in their
// unoccluded coordinate system even when a fold or a turn changes both axes.
let imeBottomPixels = null;
function syncKeyOverlayHeight() {
  if (!imeActive) {
    keyOverlayEl.style.removeProperty('height');
    keyOverlayEl.style.removeProperty('bottom');
  } else {
    const baseline = lastRenderedBounds.height || getOverlayBounds().height;
    keyOverlayEl.style.bottom = 'auto';
    keyOverlayEl.style.height = imeBottomPixels === null
      ? `${Math.round(baseline)}px`
      : `calc(100% + ${imeBottomPixels / (window.devicePixelRatio || 1)}px + var(--fd-ime-inset,0px))`;
  }
  scheduleReproject();
}

window.addEventListener('folddesk:system-ime', event => {
  const detail = event.detail;
  imeBottomPixels = detail?.visible && Number.isFinite(detail.bottomPixels) && detail.bottomPixels >= 0
    ? detail.bottomPixels : null;
  if (imeActive) syncKeyOverlayHeight();
});

function ensureRenderedRectsSynced() {
  const bounds = getOverlayBounds();
  if (
    renderedRects.length !== layout.length ||
    Math.abs(bounds.width - lastRenderedBounds.width) > 0.5 ||
    Math.abs(bounds.height - lastRenderedBounds.height) > 0.5
  ) {
    reprojectOverlay();
  }
  return getOverlayBounds();
}

function scheduleReproject() {
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    if (!activeGesture) reprojectOverlay();
  });
}

// 监听舞台容器尺寸变化（折叠/展开、横竖切换、软键盘弹出均实时重算投影坐标）
if (typeof ResizeObserver === 'function') {
  const ro = new ResizeObserver(() => scheduleReproject());
  ro.observe(keyOverlayEl);
}
window.addEventListener('resize', scheduleReproject);

// ---------------------------------------------------------------------------
// 使用态：点按发送按键 / 鼠标（组合键与键盘动作直连 pointerdown/pointerup，免疫手机拇指微滑、长按取消与多指屏蔽）
// ---------------------------------------------------------------------------

function flashSentKey(node) {
  if (!node) return;
  node.classList.add('is-sent');
  window.setTimeout(() => {
    node.classList.remove('is-sent');
  }, 170);
}

const activeTapButtons = new Map(); // pointerId -> {btn, node, index, startX, startY}
const suppressTapClickUntil = new WeakMap(); // btn -> performance.now() deadline
// An Android touch can generate its click over the newly opened image dialog.
// Consume that one click only. A new press must always work immediately.
function guardActionOpener(up) {
  const clear = () => {
    window.removeEventListener('click', intercept, true);
    window.removeEventListener('pointerdown', clear, true);
    window.clearTimeout(timer);
  };
  const intercept = e => {
    const samePointer = e.pointerId > 0 && e.pointerId === up.pointerId;
    const samePoint = Math.abs(e.clientX-up.clientX)<5 && Math.abs(e.clientY-up.clientY)<5;
    if (!samePointer && !samePoint) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    clear();
  };
  const timer = window.setTimeout(clear, 650);
  window.addEventListener('click', intercept, true);
  window.addEventListener('pointerdown', clear, true);
}
const pressCleanups = new Set();
function cancelKeyPresses() {
  for (const clear of pressCleanups) clear();
}
window.addEventListener('blur', cancelKeyPresses);
window.addEventListener('folddesk:orientation', cancelKeyPresses);
window.addEventListener('folddesk:session-end', cancelKeyPresses);
window.addEventListener('folddesk:edit-mode', cancelKeyPresses);
document.addEventListener('visibilitychange', () => { if (document.hidden) cancelKeyPresses(); });
let lastBlockedToastAt = 0;
let lastControlErrorToastAt = 0;

function activateNonHoldOverlayButton(btn, index) {
  const item = layout[index];
  if (!item || isTouchpadKey(item.keys)) return;

  if (item.keys[0] === 'DesktopRecord') {
    if (ctl.toggleRecording?.()) { flashSentKey(renderedNodes[index]); pulseHaptic(4); }
    else showToast('请在手机端连接电脑后录屏', true);
    return;
  }

  if (item.keys[0] === 'PhoneImage') {
    if (ctl.openPhoneImage?.()) { flashSentKey(renderedNodes[index]); pulseHaptic(4); }
    else showToast('请在已连接电脑的手机端发送图片或视频', true);
    return;
  }

  if (isVirtualKeyboardKey(item.keys)) {
    if (typeof ctl.toggleKeyboard === 'function') {
      ctl.toggleKeyboard(btn);
      pulseHaptic(4);
    }
    return;
  }

  if (ctl.sendKeys(item.keys) !== false) {
    flashSentKey(renderedNodes[index]);
    pulseHaptic(4);
  } else {
    const now = performance.now();
    if (now - lastBlockedToastAt > 1600) {
      lastBlockedToastAt = now;
      showToast('控制通道未就绪，按键未能发送', true);
    }
  }
}

keyOverlayEl.addEventListener('contextmenu', event => {
  if (!isEditing) event.preventDefault();
});

keyOverlayEl.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  if (isEditing) {
    if (isBatchAdjusting()) {
      return;
    }
    // 编辑态点击空白处取消选中
    if (!target.closest('.pad-item')) {
      selectKey(-1);
    }
    return;
  }

  const btn = target.closest('.pad-btn');
  if (!btn || btn.disabled || !canSendInput()) return;
  // 若刚刚已通过 pointerup 触发，跳过浏览器补发的 click（Android WebView 触控合成 click 的 detail 可能为 0），保留无障碍/键盘 click 回退。
  if ((suppressTapClickUntil.get(btn) || 0) >= performance.now()) {
    suppressTapClickUntil.delete(btn);
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  const index = Number(btn.dataset.index);
  const item = layout[index];
  if (!item || isTouchpadKey(item.keys)) return;
  activateNonHoldOverlayButton(btn, index);
});

// 使用态立即视觉按压反馈 + 组合键/键盘动作原生指针触发（0ms 响应，支持多指/拇指微移/略长按）
keyOverlayEl.addEventListener('pointerdown', event => {
  if (isEditing) return;
  const target = event.target instanceof Element ? event.target : null;
  const padItem = target?.closest('.pad-item');
  if (!padItem) return;
  if (!canSendInput()) {
    const now = performance.now();
    if (now - lastBlockedToastAt > 1800) {
      lastBlockedToastAt = now;
      showToast('当前尚未连接电脑，请先建立连接后再按远控按键', true);
    }
    return;
  }
  const btn = target?.closest('.pad-btn');
  if (!btn || btn.disabled) return;
  const node = btn.closest('.pad-item');
  if (!node || node.dataset.kind === 'touchpad') return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  if (event.pointerType !== 'mouse' && event.button !== 0 && event.button !== -1) return;

  const pid = event.pointerId;
  const index = Number(btn.dataset.index);
  const item = layout[index];
  node.classList.add('is-pressed');

  // 单键（length===1 且非键盘/摇杆）由 holdOverlayKeys 处理按住/抬起；
  // 组合键（Ctrl+C/V/Z/A、截图、任务管理器等）与「键盘」动作由此处直接接管 pointerup，不再依赖易被手机取消的 click。
  const handleAsPointerTap = Boolean(item && (item.keys.length > 1 || isScreenActionKey(item.keys)));
  if (handleAsPointerTap) {
    activeTapButtons.set(pid, {
      btn,
      node,
      index,
      startX: event.clientX,
      startY: event.clientY,
      isKeyboard: isVirtualKeyboardKey(item.keys),
    });
    event.preventDefault();
    try { btn.setPointerCapture(pid); } catch { /* Synthetic event. */ }
  }

  const clear = ev => {
    if (ev && ev.pointerId !== pid) return;
    pressCleanups.delete(clear);
    node.classList.remove('is-pressed');
    window.removeEventListener('pointerup', clear, true);
    window.removeEventListener('pointercancel', clear, true);
    window.removeEventListener('lostpointercapture', clear, true);

    const pending = activeTapButtons.get(pid);
    if (!pending) return;
    activeTapButtons.delete(pid);
    try {
      if (pending.btn.hasPointerCapture(pid)) pending.btn.releasePointerCapture(pid);
    } catch { /* Already released. */ }
    suppressTapClickUntil.set(pending.btn, performance.now() + 650);
    if (!ev || ev.type !== 'pointerup' || isEditing || !canSendInput()) return;

    const r = pending.btn.getBoundingClientRect();
    const slop = 28;
    const insideExpanded =
      ev.clientX >= r.left - slop &&
      ev.clientX <= r.right + slop &&
      ev.clientY >= r.top - slop &&
      ev.clientY <= r.bottom + slop;
    const dist = Math.hypot(ev.clientX - pending.startX, ev.clientY - pending.startY);
    if (insideExpanded || dist <= slop) {
      if (['PhoneImage', 'DesktopRecord'].includes(layout[pending.index]?.keys[0])) guardActionOpener(ev);
      activateNonHoldOverlayButton(pending.btn, pending.index);
    }
  };
  pressCleanups.add(clear);
  window.addEventListener('pointerup', clear, true);
  window.addEventListener('pointercancel', clear, true);
  window.addEventListener('lostpointercapture', clear, true);
});

window.addEventListener('folddesk:key-sent', event => {
  const idx = event?.detail?.index;
  if (Number.isInteger(idx) && renderedNodes[idx]) {
    flashSentKey(renderedNodes[idx]);
    pulseHaptic(4);
  }
});

window.addEventListener('folddesk:control-error', event => {
  const msg = event?.detail?.message;
  if (!msg) return;
  const now = performance.now();
  if (now - lastControlErrorToastAt > 1800) {
    lastControlErrorToastAt = now;
    showToast(msg, true);
  }
});

// 圆形模拟鼠标摇杆控制器（非编辑态启用，持续相对移动、不自动点击、不打断独立左右键多指拖拽）
releaseJoystick = mountJoystickInput(
  keyOverlayEl,
  () => screenEl.querySelector('video'),
  (dx, dy) => (typeof ctl.sendRelative === 'function' ? ctl.sendRelative(dx, dy) : false),
  () => ({
    usable: state.status === 'connected',
    relativePointer: typeof ctl.getRelativeSupport === 'function' ? ctl.getRelativeSupport() : relativeSupported,
    preview: state.status === 'preview',
  }),
  {
    onPreviewDelta(dx, dy) {
      if (typeof ctl.sendRelative === 'function') {
        ctl.sendRelative(dx, dy);
      }
    },
    onUnsupported(capability) {
      if (capability === null) return;
      const now = performance.now();
      if (now - lastUnsupportedToastAt > 2600) {
        lastUnsupportedToastAt = now;
        showToast('当前电脑端版本暂不支持相对鼠标移动，请升级 Windows 端至 0.6.2（仍可直接点触画面或使用左右键）', true);
      }
    },
  }
);

window.addEventListener('folddesk:ime-state', event => {
  imeActive = Boolean(event?.detail?.open);
  syncKeyOverlayHeight();
  renderedNodes.forEach((node, idx) => {
    const item = layout[idx];
    if (item && isVirtualKeyboardKey(item.keys)) {
      node.dataset.actionActive = String(imeActive);
    }
  });
});

window.addEventListener('folddesk:relative-support', event => {
  relativeSupported = event?.detail?.supported ?? null;
  renderedNodes.forEach((node, idx) => {
    const item = layout[idx];
    if (item && isTouchpadKey(item.keys) && renderedRects[idx]) {
      applyNodeVisualStyle(node, item, renderedRects[idx], idx);
    }
  });
});

window.addEventListener('folddesk:open-add-action', event => {
  const shouldOpenDialog = event?.detail?.openDialog !== false;
  if (!isEditing) setEditingMode(true);
  if (shouldOpenDialog) {
    openKeyDialog(-1, quickAddBtn, event.detail?.addWheel ? 'wheel' : 'action');
  }
});

// ---------------------------------------------------------------------------
// 布局态管理 & 实时属性调节器（大小 24~180px · 透明度 0~100%）
// ---------------------------------------------------------------------------

function triggerBeacon(indices) {
  clearTimeout(beaconTimer);
  beaconIndices = new Set(indices);
  renderedNodes.forEach((node, idx) => {
    node.classList.toggle('is-beacon', beaconIndices.has(idx));
  });
  beaconTimer = window.setTimeout(() => {
    beaconIndices.clear();
    renderedNodes.forEach(node => node.classList.remove('is-beacon'));
  }, 1800);
}

function setSliderProgress(inputEl) {
  const min = Number(inputEl.min);
  const max = Number(inputEl.max);
  const val = Number(inputEl.value);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  inputEl.style.setProperty('--pct', `${pct}%`);
}

function updateInspectorDockPosition() {
  if (!isEditing || selectedIndex < 0 || !renderedRects[selectedIndex]) return;
  const bounds = getOverlayBounds();
  const rect = renderedRects[selectedIndex];
  const centerY = rect.y + rect.height / 2;
  // 按键在画布下半区时控制台自动停靠到顶部，绝不遮挡正在调节的按键
  editInspectorEl.dataset.dock = centerY > bounds.height * 0.54 ? 'top' : 'bottom';
}

function syncInspectorFields() {
  if (!isEditing || selectedIndex < 0 || !layout[selectedIndex]) {
    editInspectorEl.hidden = true;
    appEl.dataset.hasSelection = 'false';
    return;
  }

  const item = layout[selectedIndex];
  const size = getEffectiveSize(item);
  const opacity = getEffectiveOpacity(item);
  const pct = Math.round(opacity * 100);

  inspectorNameEl.textContent = item.label;
  inspectorChordEl.textContent = formatItemBindingLabel(item.keys);
  inspDupBtn.disabled = layout.length >= MAX_KEYS_COUNT;

  sizeSliderEl.value = String(size);
  sizeValueEl.textContent = `${size} px`;
  setSliderProgress(sizeSliderEl);

  opacitySliderEl.value = String(pct);
  opacityValueEl.textContent = formatOpacityLabel(opacity);
  setSliderProgress(opacitySliderEl);
  opacityRestoreBtn.hidden = pct >= 20;

  const showSens = isTouchpadKey(item.keys) || (item.keys.length === 1 && item.keys[0] === 'MouseLeft');
  if (sensitivityControlEl) {
    sensitivityControlEl.hidden = !showSens;
    if (showSens) {
      const sens = readJoystickSensitivity();
      sensitivitySliderEl.value = String(Math.round(sens * 100));
      sensitivityValueEl.textContent = `${sens.toFixed(2)}×`;
      setSliderProgress(sensitivitySliderEl);
      sensitivityResetBtn.hidden = Math.abs(sens - DEFAULT_JOYSTICK_SENSITIVITY) < 0.01;
    }
  }

  appEl.dataset.hasSelection = 'true';
  editInspectorEl.hidden = false;
  updateInspectorDockPosition();
}

function syncEditChrome() {
  const batchActive = isBatchAdjusting();
  const targetCount = batchActive
    ? batchState.targetIndices.length
    : getBatchTargetIndices(layout, renderedRects, renderedNodes).length;

  appEl.dataset.editing = String(isEditing);
  appEl.dataset.batch = String(batchActive);
  editModeBtn.setAttribute('aria-pressed', String(isEditing));

  // 顶栏按钮切换
  toggleKeysBtn.hidden = isEditing;
  editModeBtn.hidden = isEditing;
  quickAddBtn.hidden = !isEditing || batchActive;
  batchAdjustBtn.hidden = !isEditing || batchActive;
  keysListBtn.hidden = !isEditing || batchActive;
  editDoneBtn.hidden = !isEditing || batchActive;
  batchExitBtn.hidden = !batchActive;

  quickAddBtn.disabled = layout.length >= MAX_KEYS_COUNT;
  dockAddBtn.disabled = layout.length >= MAX_KEYS_COUNT;

  const noVisibleKeys = targetCount === 0;
  batchAdjustBtn.classList.toggle('is-unavailable', noVisibleKeys);
  batchAdjustBtn.setAttribute('aria-disabled', String(noVisibleKeys));
  dockBatchBtn.classList.toggle('is-unavailable', noVisibleKeys);
  dockBatchBtn.setAttribute('aria-disabled', String(noVisibleKeys));

  updateTopbarStatusLabel();
  renderConnectionState();

  const isEmpty = layout.length === 0;
  emptyStageHintEl.hidden = !(isEmpty && (isEditing || state.status === 'preview' || state.status === 'connected'));

  if (selectedIndex >= layout.length) {
    selectedIndex = -1;
  }

  renderedNodes.forEach((node, idx) => {
    node.dataset.selected = String(isEditing && !batchActive && idx === selectedIndex);
    if (batchActive) {
      node.dataset.batchTarget = String(batchState.targetSet.has(idx));
    } else {
      delete node.dataset.batchTarget;
    }
    const btn = node.querySelector('.pad-btn');
    if (btn) btn.disabled = !isEditing && !canSendInput();
  });

  if (batchActive) {
    editInspectorEl.hidden = true;
    editDockPillEl.hidden = true;
    appEl.dataset.hasSelection = 'false';
    batchPanelEl.hidden = false;
    batchHullLayerEl.hidden = false;
    syncBatchPanelUI();
    updateBatchHullUI();
  } else {
    batchPanelEl.hidden = true;
    batchHullLayerEl.hidden = true;
    hideBatchEdgeGlows();
    if (isEditing && selectedIndex >= 0 && layout[selectedIndex]) {
      editDockPillEl.hidden = true;
      syncInspectorFields();
    } else if (isEditing) {
      editInspectorEl.hidden = true;
      appEl.dataset.hasSelection = 'false';
      editDockPillEl.hidden = layout.length === 0;
      if (!editDockPillEl.hidden) {
        updateActionDiscoveryUI();
        projectDockPosition();
      }
    } else {
      editInspectorEl.hidden = true;
      editDockPillEl.hidden = true;
      appEl.dataset.hasSelection = 'false';
    }
  }
}

// ---------------------------------------------------------------------------
// 布局态底部浮动工具栏自由拖动、限位、防误触、归位与持久化
// ---------------------------------------------------------------------------

function readDockPlacement() {
  try {
    const raw = localStorage.getItem(scoped(DOCK_STORAGE_KEY));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) {
      return {x: clamp01(parsed.x), y: clamp01(parsed.y)};
    }
  } catch { /* Storage optional. */ }
  return null;
}

function saveDockPlacement(pos) {
  try {
    if (!pos) localStorage.removeItem(scoped(DOCK_STORAGE_KEY));
    else localStorage.setItem(scoped(DOCK_STORAGE_KEY), JSON.stringify({x: clamp01(pos.x), y: clamp01(pos.y)}));
  } catch { /* Ignore storage errors. */ }
}

function getDockSafeBounds(dockW, dockH) {
  const stageBounds = getOverlayBounds();
  const minX = Math.min(DOCK_MARGIN, Math.max(0, (stageBounds.width - dockW) / 2));
  const minY = Math.min(DOCK_MARGIN, Math.max(0, (stageBounds.height - dockH) / 2));
  const maxX = Math.max(minX, stageBounds.width - dockW - minX);
  const maxY = Math.max(minY, stageBounds.height - dockH - minY);
  return {stageBounds, minX, minY, maxX, maxY};
}

function projectDockPosition() {
  if (!editDockPillEl || editDockPillEl.hidden || dockDrag?.moved) return;
  if (!dockPosition) {
    editDockPillEl.dataset.dockPlaced = 'false';
    editDockPillEl.style.removeProperty('--dock-x');
    editDockPillEl.style.removeProperty('--dock-y');
    if (dockRecenterBtn) dockRecenterBtn.hidden = true;
    return;
  }
  editDockPillEl.dataset.dockPlaced = 'true';
  const rect = editDockPillEl.getBoundingClientRect();
  const dockW = Math.max(1, rect.width || editDockPillEl.offsetWidth || 240);
  const dockH = Math.max(1, rect.height || editDockPillEl.offsetHeight || 64);
  const {minX, minY, maxX, maxY} = getDockSafeBounds(dockW, dockH);
  const px = clamp(minX + dockPosition.x * (maxX - minX), minX, maxX);
  const py = clamp(minY + dockPosition.y * (maxY - minY), minY, maxY);
  editDockPillEl.style.setProperty('--dock-x', `${Math.round(px)}px`);
  editDockPillEl.style.setProperty('--dock-y', `${Math.round(py)}px`);
  if (dockRecenterBtn) dockRecenterBtn.hidden = false;
}

function cancelDockDrag() {
  if (!dockDrag) return;
  const g = dockDrag;
  dockDrag = null;
  editDockPillEl.dataset.dockDragging = 'false';
  try {
    if (editDockPillEl.hasPointerCapture(g.pointerId)) {
      editDockPillEl.releasePointerCapture(g.pointerId);
    }
  } catch { /* Already released. */ }
  dockPosition = g.prevPosition;
  projectDockPosition();
}

function resetDockPosition() {
  cancelDockDrag();
  dockPosition = null;
  saveDockPlacement(null);
  projectDockPosition();
  showToast('布局工具栏已恢复到底部默认位置');
  announce('布局工具栏已恢复到底部默认位置');
}

editDockPillEl.addEventListener('pointerdown', event => {
  if (!isEditing || isBatchAdjusting()) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const stageRect = keyOverlayEl.getBoundingClientRect();
  const dockRect = editDockPillEl.getBoundingClientRect();
  if (!stageRect.width || !stageRect.height || !dockRect.width || !dockRect.height) return;

  dockDrag = {
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startX: dockRect.left - stageRect.left,
    startY: dockRect.top - stageRect.top,
    dockW: dockRect.width,
    dockH: dockRect.height,
    currentX: dockRect.left - stageRect.left,
    currentY: dockRect.top - stageRect.top,
    prevPosition: dockPosition ? {...dockPosition} : null,
    moved: false,
  };
});

window.addEventListener('pointermove', event => {
  if (!dockDrag || event.pointerId !== dockDrag.pointerId) return;
  const g = dockDrag;
  const dx = event.clientX - g.startClientX;
  const dy = event.clientY - g.startClientY;

  if (!g.moved) {
    if (Math.hypot(dx, dy) < DOCK_DRAG_SLOP) return;
    g.moved = true;
    editDockPillEl.dataset.dockPlaced = 'true';
    editDockPillEl.dataset.dockDragging = 'true';
    try { editDockPillEl.setPointerCapture(g.pointerId); } catch { /* Synthetic event. */ }
  }

  const {minX, minY, maxX, maxY} = getDockSafeBounds(g.dockW, g.dockH);
  g.currentX = clamp(g.startX + dx, minX, maxX);
  g.currentY = clamp(g.startY + dy, minY, maxY);
  editDockPillEl.style.setProperty('--dock-x', `${Math.round(g.currentX)}px`);
  editDockPillEl.style.setProperty('--dock-y', `${Math.round(g.currentY)}px`);
  event.preventDefault();
});

function finishDockDrag(event, cancelled) {
  if (!dockDrag || event.pointerId !== dockDrag.pointerId) return;
  if (cancelled) {
    cancelDockDrag();
    return;
  }
  const g = dockDrag;
  dockDrag = null;
  editDockPillEl.dataset.dockDragging = 'false';
  try {
    if (editDockPillEl.hasPointerCapture(g.pointerId)) {
      editDockPillEl.releasePointerCapture(g.pointerId);
    }
  } catch { /* Already released. */ }

  if (!g.moved) return;

  // Suppress any trailing click synthesized on buttons inside the dock after a drag gesture.
  suppressDockClickUntil = performance.now() + 500;
  const {minX, minY, maxX, maxY} = getDockSafeBounds(g.dockW, g.dockH);
  const travelX = maxX - minX;
  const travelY = maxY - minY;
  dockPosition = {
    x: travelX > 0 ? clamp01((g.currentX - minX) / travelX) : 0.5,
    y: travelY > 0 ? clamp01((g.currentY - minY) / travelY) : 1,
  };
  saveDockPlacement(dockPosition);
  projectDockPosition();
  announce('已移动布局工具栏位置');
}

window.addEventListener('pointerup', event => finishDockDrag(event, false), true);
window.addEventListener('pointercancel', event => finishDockDrag(event, true), true);

editDockPillEl.addEventListener('click', event => {
  if (performance.now() < suppressDockClickUntil) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);

if (dockRecenterBtn) {
  dockRecenterBtn.addEventListener('click', () => resetDockPosition());
}
if (editDockGripEl) {
  editDockGripEl.addEventListener('dblclick', () => {
    if (dockPosition) resetDockPosition();
  });
}

function selectKey(index) {
  if (isBatchAdjusting()) return;
  if (selectedIndex !== index) {
    flushInspectorIfDirty();
  }
  selectedIndex = index >= 0 && index < layout.length ? index : -1;
  syncEditChrome();
}

function setEditingMode(nextEditing) {
  cancelActiveGesture();
  cancelDockDrag();
  if (!nextEditing && isBatchAdjusting()) {
    restoreBatchSnapshotInternal();
  } else {
    flushInspectorIfDirty();
  }

  const target = Boolean(nextEditing);
  if (target) {
    releaseJoystick();
  }
  if (target && keysHidden) {
    setKeysHidden(false);
  }
  isEditing = target;
  if(!isEditing && slot()){
    setKeysHidden(flag('FoldDesk.hideKeys'));
    extraKeys(!keysHidden && flag('FoldDesk.extraKeys'));
  }
  if (!isEditing) {
    selectedIndex = -1;
    hideSnapGuides();
  }
  window.dispatchEvent(new CustomEvent('folddesk:edit-mode', {detail: {editing: isEditing}}));
  if (renderedNodes.length === layout.length) {
    syncEditChrome();
    reprojectOverlay();
  } else {
    renderOverlay();
  }
  announce(isEditing ? '已进入按键二维布局编辑模式' : '已退出布局编辑，回到使用态');
}

editModeBtn.addEventListener('click', () => setEditingMode(true));
editDoneBtn.addEventListener('click', () => setEditingMode(false));

quickAddBtn.addEventListener('click', () => openKeyDialog(-1, quickAddBtn));
dockAddBtn.addEventListener('click', () => openKeyDialog(-1, dockAddBtn));
emptyAddBtn.addEventListener('click', () => openKeyDialog(-1, emptyAddBtn));

batchAdjustBtn.addEventListener('click', () => enterBatchAdjust(batchAdjustBtn));
dockBatchBtn.addEventListener('click', () => enterBatchAdjust(dockBatchBtn));
batchExitBtn.addEventListener('click', () => exitBatchAndEditMode());

dockResetBtn.addEventListener('click', () => openResetDialog(dockResetBtn));
emptyResetBtn.addEventListener('click', () => openResetDialog(emptyResetBtn));

keysListBtn.addEventListener('click', () => openKeysListDialog(keysListBtn));

const schemes = mountLayouts({
  current: () => cloneLayout(layout),
  connected: () => state.status === 'connected',
  restored() {
    cancelActiveGesture();
    cancelDockDrag();
    selectedIndex = -1;
    inspectorDirty = false;
    layout = cloneLayout(ctl.readLayout());
    dockPosition = readDockPlacement();
    notifyLayoutPresence();
    renderOverlay();
    projectDockPosition();
    window.dispatchEvent(new Event('folddesk:fit-video'));
    window.dispatchEvent(new Event('folddesk:layout-restored'));
    showToast('方案已应用，可继续调整或点「完成」');
  }
});
function showLayouts(trigger) {
  if (!isEditing || isBatchAdjusting()) return;
  flushInspectorIfDirty();
  schemes.open(trigger);
}
const layoutsBtn = document.getElementById('dock-layouts');
layoutsBtn.addEventListener('click', () => showLayouts(layoutsBtn));
document.getElementById('list-layouts').addEventListener('click', () => {
  keysListDialog.close('layouts');
  showLayouts(keysListBtn);
});

// ---------------------------------------------------------------------------
// 统一调整模式（覆盖当前画面全部可见操作按键；未平移时自动键保留自动布局）
// ---------------------------------------------------------------------------

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.width - 1 &&
    a.x + a.width > b.x + 1 &&
    a.y < b.y + b.height - 1 &&
    a.y + a.height > b.y + 1
  );
}

function countOverlappingPairs(rects) {
  let count = 0;
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      if (rectsOverlap(rects[i], rects[j])) count += 1;
    }
  }
  return count;
}

function countAutoOverlapPairs(snapshotItems, targetIndices, allRects) {
  const autoRects = [];
  for (const idx of targetIndices) {
    if (!hasExplicitPosition(snapshotItems[idx]) && allRects[idx]) {
      autoRects.push(allRects[idx]);
    }
  }
  return countOverlappingPairs(autoRects);
}

function computeCommonShiftBounds(rects, bounds) {
  if (!rects.length) return {txMin: 0, txMax: 0, tyMin: 0, tyMax: 0};
  let txMin = -Infinity;
  let txMax = Infinity;
  let tyMin = -Infinity;
  let tyMax = Infinity;
  for (const r of rects) {
    txMin = Math.max(txMin, -r.x);
    txMax = Math.min(txMax, bounds.width - (r.x + r.width));
    tyMin = Math.max(tyMin, -r.y);
    tyMax = Math.min(tyMax, bounds.height - (r.y + r.height));
  }
  if (txMin > txMax) {
    txMin = 0;
    txMax = 0;
  }
  if (tyMin > tyMax) {
    tyMin = 0;
    tyMax = 0;
  }
  return {txMin, txMax, tyMin, tyMax};
}

function evaluateUnifiedSize(sizeCandidate, snapshotItems, targetIndices, anchors, bounds, opts = {}) {
  const moveTouched = Boolean(opts.moveTouched);
  const origAutoOverlapPairs = Number.isFinite(opts.origAutoOverlapPairs) ? opts.origAutoOverlapPairs : 0;

  if (moveTouched) {
    const proposed = [];
    let minL = Infinity;
    let maxR = -Infinity;
    let minT = Infinity;
    let maxB = -Infinity;

    for (let k = 0; k < targetIndices.length; k++) {
      const idx = targetIndices[k];
      const box = computeRawKeyBoxForSize(snapshotItems[idx], sizeCandidate);
      if (box.width > bounds.width + 0.5 || box.height > bounds.height + 0.5) {
        return {feasible: false, reason: 'viewport'};
      }
      const anchor = anchors[k];
      const x = anchor.cx - box.width / 2;
      const y = anchor.cy - box.height / 2;
      if (x < minL) minL = x;
      if (x + box.width > maxR) maxR = x + box.width;
      if (y < minT) minT = y;
      if (y + box.height > maxB) maxB = y + box.height;
      proposed.push({x, y, width: box.width, height: box.height, radius: box.radius});
    }

    const spanW = maxR - minL;
    const spanH = maxB - minT;
    if (spanW > bounds.width + 0.5 || spanH > bounds.height + 0.5) {
      return {feasible: false, reason: 'span'};
    }

    let shiftX = 0;
    if (minL < 0) shiftX = -minL;
    else if (maxR > bounds.width) shiftX = bounds.width - maxR;

    let shiftY = 0;
    if (minT < 0) shiftY = -minT;
    else if (maxB > bounds.height) shiftY = bounds.height - maxB;

    const rects = proposed.map(r => ({
      x: clamp(r.x + shiftX, 0, Math.max(0, bounds.width - r.width)),
      y: clamp(r.y + shiftY, 0, Math.max(0, bounds.height - r.height)),
      width: r.width,
      height: r.height,
      radius: r.radius,
    }));

    return {
      feasible: true,
      rects,
      overlapPairs: countOverlappingPairs(rects),
    };
  }

  // 未执行整组平移：自动排布键继续走自动布局（绝不写入 position），显式坐标键保持原中心
  const autoEntries = [];
  const explicitEntries = [];
  for (let k = 0; k < targetIndices.length; k++) {
    const idx = targetIndices[k];
    if (hasExplicitPosition(snapshotItems[idx])) {
      explicitEntries.push({k, idx});
    } else {
      autoEntries.push({k, idx});
    }
  }

  const rects = new Array(targetIndices.length);

  if (autoEntries.length > 0) {
    const rawBoxes = new Map();
    for (const entry of autoEntries) {
      const raw = computeRawKeyBoxForSize(snapshotItems[entry.idx], sizeCandidate);
      if (raw.width > bounds.width + 0.5 || raw.height > bounds.height + 0.5) {
        return {feasible: false, reason: 'viewport'};
      }
      rawBoxes.set(entry.idx, raw);
    }

    const candidateItems = snapshotItems.map(item => (item ? {...item} : item));
    for (const entry of autoEntries) {
      const next = {...snapshotItems[entry.idx], size: sizeCandidate};
      delete next.position;
      candidateItems[entry.idx] = next;
    }

    const resolved = resolveAllRects(candidateItems, bounds);
    const autoRects = [];
    for (const entry of autoEntries) {
      const r = resolved[entry.idx];
      const raw = rawBoxes.get(entry.idx);
      if (!r || r.width < raw.width - 0.5 || r.height < raw.height - 0.5) {
        return {feasible: false, reason: 'auto-fit'};
      }
      if (
        r.x < -0.5 ||
        r.y < -0.5 ||
        r.x + r.width > bounds.width + 0.5 ||
        r.y + r.height > bounds.height + 0.5
      ) {
        return {feasible: false, reason: 'bounds'};
      }
      autoRects.push(r);
      rects[entry.k] = r;
    }

    if (countOverlappingPairs(autoRects) > origAutoOverlapPairs) {
      return {feasible: false, reason: 'auto-overlap'};
    }
  }

  if (explicitEntries.length > 0) {
    const proposed = [];
    let minL = Infinity;
    let maxR = -Infinity;
    let minT = Infinity;
    let maxB = -Infinity;

    for (const entry of explicitEntries) {
      const box = computeRawKeyBoxForSize(snapshotItems[entry.idx], sizeCandidate);
      if (box.width > bounds.width + 0.5 || box.height > bounds.height + 0.5) {
        return {feasible: false, reason: 'viewport'};
      }
      const anchor = anchors[entry.k];
      const x = anchor.cx - box.width / 2;
      const y = anchor.cy - box.height / 2;
      if (x < minL) minL = x;
      if (x + box.width > maxR) maxR = x + box.width;
      if (y < minT) minT = y;
      if (y + box.height > maxB) maxB = y + box.height;
      proposed.push({k: entry.k, x, y, width: box.width, height: box.height, radius: box.radius});
    }

    const spanW = maxR - minL;
    const spanH = maxB - minT;
    if (spanW > bounds.width + 0.5 || spanH > bounds.height + 0.5) {
      return {feasible: false, reason: 'span'};
    }

    let shiftX = 0;
    if (minL < 0) shiftX = -minL;
    else if (maxR > bounds.width) shiftX = bounds.width - maxR;

    let shiftY = 0;
    if (minT < 0) shiftY = -minT;
    else if (maxB > bounds.height) shiftY = bounds.height - maxB;

    for (const r of proposed) {
      rects[r.k] = {
        x: clamp(r.x + shiftX, 0, Math.max(0, bounds.width - r.width)),
        y: clamp(r.y + shiftY, 0, Math.max(0, bounds.height - r.height)),
        width: r.width,
        height: r.height,
        radius: r.radius,
      };
    }
  }

  return {
    feasible: true,
    rects,
    overlapPairs: countOverlappingPairs(rects),
  };
}

function computeMaxPlaceableSize(snapshotItems, targetIndices, anchors, bounds, opts = {}) {
  if (!targetIndices.length) return 0;
  const upper = Math.min(MAX_KEY_SIZE, Math.max(MIN_KEY_SIZE, Math.floor(bounds.width)));
  for (let s = upper; s >= MIN_KEY_SIZE; s--) {
    if (evaluateUnifiedSize(s, snapshotItems, targetIndices, anchors, bounds, opts).feasible) {
      return s;
    }
  }
  return 0;
}

function computeAnchorsFromRects(targetIndices, rects) {
  return targetIndices.map(idx => {
    const r = rects[idx];
    return {cx: r.x + r.width / 2, cy: r.y + r.height / 2};
  });
}

function hideBatchEdgeGlows() {
  batchEdgeTopEl.hidden = true;
  batchEdgeBottomEl.hidden = true;
  batchEdgeLeftEl.hidden = true;
  batchEdgeRightEl.hidden = true;
  batchHullEl.dataset.edgeHit = 'false';
}

function showBatchEdgeGlows(hit) {
  const any = Boolean(hit && (hit.top || hit.bottom || hit.left || hit.right));
  batchEdgeTopEl.hidden = !(hit && hit.top);
  batchEdgeBottomEl.hidden = !(hit && hit.bottom);
  batchEdgeLeftEl.hidden = !(hit && hit.left);
  batchEdgeRightEl.hidden = !(hit && hit.right);
  batchHullEl.dataset.edgeHit = String(any);
}

function updateBatchHullUI() {
  if (!isBatchAdjusting() || !batchState.targetIndices.length) {
    batchHullEl.hidden = true;
    return;
  }
  const bounds = getOverlayBounds();
  let minX = Infinity;
  let minY = Infinity;
  let maxR = -Infinity;
  let maxB = -Infinity;
  for (const idx of batchState.targetIndices) {
    const r = renderedRects[idx];
    if (!r) continue;
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxR) maxR = r.x + r.width;
    if (r.y + r.height > maxB) maxB = r.y + r.height;
  }
  if (!Number.isFinite(minX)) {
    batchHullEl.hidden = true;
    return;
  }

  const pad = 5;
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  const rEdge = Math.min(bounds.width, maxR + pad);
  const bEdge = Math.min(bounds.height, maxB + pad);
  const w = Math.max(12, rEdge - x);
  const h = Math.max(12, bEdge - y);

  batchHullEl.style.setProperty('--hull-x', `${x}px`);
  batchHullEl.style.setProperty('--hull-y', `${y}px`);
  batchHullEl.style.setProperty('--hull-w', `${w}px`);
  batchHullEl.style.setProperty('--hull-h', `${h}px`);
  batchHullEl.dataset.tagInside = String(y < 28);
  batchHullTagEl.textContent = `共 ${batchState.targetIndices.length} 键 · 拖动平移整组`;
  batchHullEl.hidden = false;

  if (!batchState.manualDock) {
    const groupCenterY = (minY + maxB) / 2;
    batchPanelEl.dataset.dock = groupCenterY > bounds.height * 0.54 ? 'top' : 'bottom';
  } else {
    batchPanelEl.dataset.dock = batchState.manualDock;
  }
}

function refreshBatchMetricsForViewport(bounds) {
  if (!isBatchAdjusting()) return;
  const b = batchState;
  if (!b.moveTouched) {
    const origRects = resolveAllRects(b.snapshotLayout, bounds);
    b.resizeAnchors = computeAnchorsFromRects(b.targetIndices, origRects);
    b.origAutoOverlapPairs = countAutoOverlapPairs(b.snapshotLayout, b.targetIndices, origRects);
    b.origOverlapPairs = countOverlappingPairs(b.targetIndices.map(idx => origRects[idx]).filter(Boolean));
  } else {
    b.resizeAnchors = computeAnchorsFromRects(b.targetIndices, renderedRects);
  }
  b.maxPlaceableSize = computeMaxPlaceableSize(
    b.snapshotLayout,
    b.targetIndices,
    b.resizeAnchors,
    bounds,
    {moveTouched: b.moveTouched, origAutoOverlapPairs: b.origAutoOverlapPairs}
  );
  if (b.sizeTouched && b.maxPlaceableSize > 0 && b.sizeValue > b.maxPlaceableSize) {
    b.limitFeedback = `当前视口最大可投放 ${b.maxPlaceableSize} px`;
    b.limitFeedbackTone = 'champagne';
  } else {
    b.limitFeedback = '';
  }
}

function isBatchDirty() {
  return Boolean(batchState && (batchState.sizeTouched || batchState.opacityTouched || batchState.moveTouched));
}

function syncBatchPanelUI() {
  if (!isBatchAdjusting()) return;
  const b = batchState;
  const dirty = isBatchDirty();
  const maxPlaceable = b.maxPlaceableSize;

  batchCountBadgeEl.textContent = `${b.targetIndices.length} 键`;
  batchStateBadgeEl.textContent = dirty ? '预览中 · 未保存' : '以当前值为起点';
  batchStateBadgeEl.setAttribute('data-tone', dirty ? 'champagne' : 'neutral');

  // 1) Size control & mixed / limit indicators
  const maxPct = maxPlaceable >= MIN_KEY_SIZE
    ? ((maxPlaceable - MIN_KEY_SIZE) / (MAX_KEY_SIZE - MIN_KEY_SIZE)) * 100
    : 0;
  batchSizeSliderEl.style.setProperty('--max-pct', `${clamp(maxPct, 0, 100).toFixed(2)}%`);
  batchSizeSliderEl.disabled = maxPlaceable < MIN_KEY_SIZE;
  batchSizeSliderEl.dataset.untouched = String(!b.sizeTouched);
  const displaySliderSize = b.sizeTouched
    ? b.sizeValue
    : clamp(b.initialSize, MIN_KEY_SIZE, maxPlaceable >= MIN_KEY_SIZE ? maxPlaceable : MAX_KEY_SIZE);
  batchSizeSliderEl.value = String(displaySliderSize);
  setSliderProgress(batchSizeSliderEl);

  batchSizeCapEndEl.textContent = maxPlaceable >= MIN_KEY_SIZE && maxPlaceable < MAX_KEY_SIZE
    ? `上限 ${maxPlaceable} px`
    : `${MAX_KEY_SIZE} px`;

  if (b.sizeTouched) {
    batchSizeTagEl.textContent = '已统一';
    batchSizeTagEl.setAttribute('data-tone', 'sapphire');
    batchSizeTagEl.hidden = false;
    batchSizeValueEl.textContent = `${b.sizeValue} px`;
    batchSizeResetBtn.hidden = false;
  } else if (b.sizeMixed) {
    batchSizeTagEl.textContent = '异尺寸';
    batchSizeTagEl.setAttribute('data-tone', 'champagne');
    batchSizeTagEl.hidden = false;
    batchSizeValueEl.textContent = `${b.minOrigSize}–${b.maxOrigSize} px`;
    batchSizeResetBtn.hidden = true;
  } else {
    batchSizeTagEl.textContent = '原值';
    batchSizeTagEl.setAttribute('data-tone', 'neutral');
    batchSizeTagEl.hidden = false;
    batchSizeValueEl.textContent = `${b.minOrigSize} px`;
    batchSizeResetBtn.hidden = true;
  }

  if (maxPlaceable < MIN_KEY_SIZE) {
    batchSizeNoteEl.textContent = '当前画面跨度过紧，暂不可统一放大；可切换横屏或先收拢单键间距。';
    batchSizeNoteEl.setAttribute('data-tone', 'rose');
    batchSizeNoteEl.hidden = false;
  } else if (b.limitFeedback) {
    batchSizeNoteEl.textContent = b.limitFeedback;
    batchSizeNoteEl.setAttribute('data-tone', b.limitFeedbackTone || 'champagne');
    batchSizeNoteEl.hidden = false;
  } else if (maxPlaceable < MAX_KEY_SIZE) {
    batchSizeNoteEl.textContent = `按当前画面排布，最大可投放 ${maxPlaceable} px`;
    batchSizeNoteEl.setAttribute('data-tone', 'champagne');
    batchSizeNoteEl.hidden = false;
  } else {
    batchSizeNoteEl.textContent = '';
    batchSizeNoteEl.hidden = true;
  }

  // 2) Opacity control & mixed indicator
  batchOpacitySliderEl.dataset.untouched = String(!b.opacityTouched);
  const displayOpacityPct = b.opacityTouched ? b.opacityPct : b.initialOpacityPct;
  batchOpacitySliderEl.value = String(displayOpacityPct);
  setSliderProgress(batchOpacitySliderEl);

  if (b.opacityTouched) {
    batchOpacityTagEl.textContent = '已统一';
    batchOpacityTagEl.setAttribute('data-tone', 'sapphire');
    batchOpacityTagEl.hidden = false;
    batchOpacityValueEl.textContent = formatOpacityLabel(b.opacityPct / 100);
    batchOpacityResetBtn.hidden = false;
    batchOpacityVisibleBtn.hidden = b.opacityPct >= 20;
  } else if (b.opacityMixed) {
    batchOpacityTagEl.textContent = '异透明度';
    batchOpacityTagEl.setAttribute('data-tone', 'champagne');
    batchOpacityTagEl.hidden = false;
    batchOpacityValueEl.textContent = `${b.minOrigOpacity}%–${b.maxOrigOpacity}%`;
    batchOpacityResetBtn.hidden = true;
    batchOpacityVisibleBtn.hidden = true;
  } else {
    batchOpacityTagEl.textContent = '原值';
    batchOpacityTagEl.setAttribute('data-tone', 'neutral');
    batchOpacityTagEl.hidden = false;
    batchOpacityValueEl.textContent = formatOpacityLabel(b.minOrigOpacity / 100);
    batchOpacityResetBtn.hidden = true;
    batchOpacityVisibleBtn.hidden = true;
  }

  // 3) Move status & nudge bounds
  const bounds = getOverlayBounds();
  const targetRects = b.targetIndices.map(idx => renderedRects[idx]).filter(Boolean);
  const shiftBounds = computeCommonShiftBounds(targetRects, bounds);
  if (b.moveTouched) {
    const sx = Math.round(b.totalShiftX);
    const sy = Math.round(b.totalShiftY);
    batchMoveStatusEl.textContent = `整组平移 ${sx >= 0 ? '+' : ''}${sx}, ${sy >= 0 ? '+' : ''}${sy} px`;
    batchMoveStatusEl.dataset.active = 'true';
    batchMoveResetBtn.hidden = false;
  } else {
    batchMoveStatusEl.textContent = '在画面拖动或点方向键平移整组';
    batchMoveStatusEl.dataset.active = 'false';
    batchMoveResetBtn.hidden = true;
  }

  for (const btn of batchNudgeBtns) {
    const nx = Number(btn.dataset.nudgeX || 0);
    const ny = Number(btn.dataset.nudgeY || 0);
    const blocked =
      (nx < 0 && shiftBounds.txMin >= -0.5) ||
      (nx > 0 && shiftBounds.txMax <= 0.5) ||
      (ny < 0 && shiftBounds.tyMin >= -0.5) ||
      (ny > 0 && shiftBounds.tyMax <= 0.5);
    btn.disabled = blocked;
  }

  batchConfirmBtn.disabled = !dirty;
  batchConfirmBtn.textContent = dirty ? '确认保存' : '未改动';
}

function enterBatchAdjust(triggerEl) {
  if (!isEditing || isBatchAdjusting()) return;
  cancelActiveGesture();
  flushInspectorIfDirty();

  const targetIndices = getBatchTargetIndices(layout, renderedRects, renderedNodes);
  if (targetIndices.length === 0) {
    showToast('当前画面暂无可调整的按键');
    announce('当前画面暂无可调整的按键，无法进入统一调整');
    return;
  }

  selectedIndex = -1;
  const snapshotLayout = cloneLayout(layout);

  // 先同步切换顶栏批处理态，确保立即采集到稳定的画布容器尺寸（避免窄屏首帧换行差值）
  appEl.dataset.batch = 'true';
  quickAddBtn.hidden = true;
  batchAdjustBtn.hidden = true;
  keysListBtn.hidden = true;
  editDoneBtn.hidden = true;
  batchExitBtn.hidden = false;

  const bounds = getOverlayBounds();
  renderedRects = resolveAllRects(snapshotLayout, bounds);
  lastRenderedBounds = {width: bounds.width, height: bounds.height};
  const targetRects = targetIndices.map(idx => renderedRects[idx]);
  const anchors = computeAnchorsFromRects(targetIndices, renderedRects);
  const origAutoOverlapPairs = countAutoOverlapPairs(snapshotLayout, targetIndices, renderedRects);

  const origSizes = targetIndices.map(idx => getEffectiveSize(snapshotLayout[idx]));
  const minOrigSize = Math.min(...origSizes);
  const maxOrigSize = Math.max(...origSizes);
  const sizeMixed = minOrigSize !== maxOrigSize;
  const initialSize = sizeMixed
    ? Math.round(origSizes.reduce((s, v) => s + v, 0) / origSizes.length)
    : minOrigSize;

  const origOpacities = targetIndices.map(idx => Math.round(getEffectiveOpacity(snapshotLayout[idx]) * 100));
  const minOrigOpacity = Math.min(...origOpacities);
  const maxOrigOpacity = Math.max(...origOpacities);
  const opacityMixed = minOrigOpacity !== maxOrigOpacity;
  const initialOpacityPct = opacityMixed
    ? Math.round(origOpacities.reduce((s, v) => s + v, 0) / origOpacities.length)
    : minOrigOpacity;

  const maxPlaceableSize = computeMaxPlaceableSize(
    snapshotLayout,
    targetIndices,
    anchors,
    bounds,
    {moveTouched: false, origAutoOverlapPairs}
  );

  batchState = {
    snapshotLayout,
    targetIndices,
    targetSet: new Set(targetIndices),
    minOrigSize,
    maxOrigSize,
    sizeMixed,
    initialSize,
    minOrigOpacity,
    maxOrigOpacity,
    opacityMixed,
    initialOpacityPct,
    sizeTouched: false,
    sizeValue: clamp(initialSize, MIN_KEY_SIZE, maxPlaceableSize >= MIN_KEY_SIZE ? maxPlaceableSize : MAX_KEY_SIZE),
    opacityTouched: false,
    opacityPct: initialOpacityPct,
    moveTouched: false,
    totalShiftX: 0,
    totalShiftY: 0,
    resizeAnchors: anchors,
    origAutoOverlapPairs,
    origOverlapPairs: countOverlappingPairs(targetRects),
    maxPlaceableSize,
    limitFeedback: '',
    limitFeedbackTone: 'champagne',
    manualDock: null,
    returnFocus: triggerEl instanceof HTMLElement ? triggerEl : batchAdjustBtn,
  };

  if (renderedNodes.length === layout.length) {
    layout.forEach((item, index) => {
      const node = renderedNodes[index];
      if (node && renderedRects[index]) {
        applyNodeVisualStyle(node, item, renderedRects[index], index);
      }
    });
    syncEditChrome();
    const settledBounds = getOverlayBounds();
    if (
      Math.abs(settledBounds.width - bounds.width) > 0.5 ||
      Math.abs(settledBounds.height - bounds.height) > 0.5
    ) {
      reprojectOverlay();
    }
  } else {
    renderOverlay();
  }
  announce(`已进入统一调整，共 ${targetIndices.length} 个按键`);
}

function restoreBatchSnapshotInternal() {
  if (!batchState) return null;
  const focusTarget = batchState.returnFocus;
  layout = cloneLayout(batchState.snapshotLayout);
  batchState = null;
  hideBatchEdgeGlows();
  hideSnapGuides();
  return focusTarget;
}

function syncOverlayPreservingNodes() {
  if (renderedNodes.length === layout.length) {
    syncEditChrome();
    reprojectOverlay();
  } else {
    renderOverlay();
  }
}

function cancelBatchAdjust(reason = 'cancel') {
  if (!isBatchAdjusting()) return;
  cancelActiveGesture();
  const focusTarget = restoreBatchSnapshotInternal();
  syncOverlayPreservingNodes();
  const msg = reason === 'back' || reason === 'escape'
    ? '已退出统一调整，恢复进入前布局'
    : '已取消统一调整，恢复进入前布局';
  showToast(msg);
  announce(msg);
  restoreFocus(focusTarget, batchAdjustBtn);
}

function exitBatchAndEditMode() {
  if (!isBatchAdjusting()) {
    setEditingMode(false);
    return;
  }
  cancelActiveGesture();
  restoreBatchSnapshotInternal();
  isEditing = false;
  selectedIndex = -1;
  syncOverlayPreservingNodes();
  showToast('已放弃未保存的统一调整并退出编辑');
  announce('已放弃未保存的统一调整并退出布局编辑');
  restoreFocus(editModeBtn, editModeBtn);
}

function confirmBatchAdjust() {
  if (!isBatchAdjusting()) return;
  cancelActiveGesture();
  const b = batchState;
  if (!isBatchDirty()) {
    const focusTarget = restoreBatchSnapshotInternal();
    syncOverlayPreservingNodes();
    restoreFocus(focusTarget, batchAdjustBtn);
    return;
  }

  // 严格构造最终布局：未改动的属性保持原值；仅调大小/不透明度时不给自动键强行写 position；未加入/隐藏项保留原样
  const snapshotCopy = cloneLayout(b.snapshotLayout);
  const finalLayout = cloneLayout(b.snapshotLayout);
  for (const idx of b.targetIndices) {
    const orig = b.snapshotLayout[idx];
    const preview = layout[idx];
    const nextItem = cloneKeyItem(orig);
    if (b.sizeTouched && Number.isFinite(preview.size)) {
      nextItem.size = clampSize(preview.size);
    }
    if (b.opacityTouched && Number.isFinite(preview.opacity)) {
      nextItem.opacity = Number(clamp01(preview.opacity).toFixed(3));
    }
    if (b.moveTouched && preview.position) {
      nextItem.position = {
        x: clamp01(preview.position.x),
        y: clamp01(preview.position.y),
      };
    } else if (b.sizeTouched && hasExplicitPosition(orig) && preview.position) {
      nextItem.position = {
        x: clamp01(preview.position.x),
        y: clamp01(preview.position.y),
      };
    }
    finalLayout[idx] = nextItem;
  }

  const focusTarget = b.returnFocus;
  const count = b.targetIndices.length;

  try {
    persistLayout(finalLayout, {throwOnError: true, rerender: false});
  } catch (error) {
    // 若 localStorage / saveLayout 保存抛错，严格回滚到进入前布局并重绘，绝不留下看似已保存的假象
    layout = snapshotCopy;
    batchState = null;
    hideBatchEdgeGlows();
    hideSnapGuides();
    syncOverlayPreservingNodes();
    const errMsg = error?.message
      ? `保存失败（${error.message}），已恢复进入前布局`
      : '保存按键布局失败，已恢复进入前布局';
    showToast(errMsg, true);
    announce(errMsg);
    restoreFocus(focusTarget, batchAdjustBtn);
    return;
  }

  batchState = null;
  hideBatchEdgeGlows();
  hideSnapGuides();
  syncOverlayPreservingNodes();
  showToast(`已保存 ${count} 个按键的统一调整`);
  announce(`已保存 ${count} 个按键的统一调整`);
  restoreFocus(focusTarget, editDoneBtn);
}

function applyBatchSizePreview(requestedRaw) {
  if (!isBatchAdjusting()) return;
  const b = batchState;
  const bounds = ensureRenderedRectsSynced();
  const evalOpts = {moveTouched: b.moveTouched, origAutoOverlapPairs: b.origAutoOverlapPairs};
  const maxPlaceable = computeMaxPlaceableSize(
    b.snapshotLayout,
    b.targetIndices,
    b.resizeAnchors,
    bounds,
    evalOpts
  );
  b.maxPlaceableSize = maxPlaceable;

  if (maxPlaceable < MIN_KEY_SIZE) {
    b.limitFeedback = '当前画面跨度过紧，无法统一调整大小';
    b.limitFeedbackTone = 'rose';
    syncBatchPanelUI();
    return;
  }

  const requested = clampSize(Number(requestedRaw));
  const clamped = Math.min(requested, maxPlaceable);
  const hitCap = requested > maxPlaceable;
  const evalResult = evaluateUnifiedSize(
    clamped,
    b.snapshotLayout,
    b.targetIndices,
    b.resizeAnchors,
    bounds,
    evalOpts
  );
  if (!evalResult.feasible) {
    b.limitFeedback = `尺寸 ${requested} px 超出当前画面可投放范围`;
    b.limitFeedbackTone = 'rose';
    syncBatchPanelUI();
    return;
  }

  b.sizeTouched = true;
  b.sizeValue = clamped;

  if (hitCap) {
    b.limitFeedback = `已限制在当前可投放上限 ${maxPlaceable} px（再大将超出或挤碰排布）`;
    b.limitFeedbackTone = 'rose';
    pulseHaptic(6);
  } else if (evalResult.overlapPairs > b.origOverlapPairs) {
    b.limitFeedback = `当前大小下有 ${evalResult.overlapPairs} 组按键重叠，可适当调小或先拉开间距`;
    b.limitFeedbackTone = 'champagne';
  } else {
    b.limitFeedback = '';
  }

  for (let k = 0; k < b.targetIndices.length; k++) {
    const idx = b.targetIndices[k];
    const nextRect = evalResult.rects[k];
    const orig = b.snapshotLayout[idx];
    layout[idx].size = clamped;
    if (b.moveTouched || hasExplicitPosition(orig)) {
      layout[idx].position = normalizePlacement(nextRect, bounds);
    } else {
      delete layout[idx].position;
    }
    renderedRects[idx] = nextRect;
    const node = renderedNodes[idx];
    if (node) applyNodeVisualStyle(node, layout[idx], nextRect, idx);
  }

  syncBatchPanelUI();
  updateBatchHullUI();
}

function resetBatchSizeToOriginal() {
  if (!isBatchAdjusting() || !batchState.sizeTouched) return;
  const b = batchState;
  const bounds = ensureRenderedRectsSynced();
  b.sizeTouched = false;
  b.limitFeedback = '';

  if (!b.moveTouched) {
    for (const idx of b.targetIndices) {
      const orig = b.snapshotLayout[idx];
      if (orig.size === undefined) delete layout[idx].size;
      else layout[idx].size = orig.size;
      if (hasExplicitPosition(orig)) layout[idx].position = {...orig.position};
      else delete layout[idx].position;
    }
    renderedRects = resolveAllRects(layout, bounds);
    b.resizeAnchors = computeAnchorsFromRects(b.targetIndices, renderedRects);
  } else {
    const proposed = [];
    let minL = Infinity;
    let maxR = -Infinity;
    let minT = Infinity;
    let maxB = -Infinity;
    for (let k = 0; k < b.targetIndices.length; k++) {
      const idx = b.targetIndices[k];
      const orig = b.snapshotLayout[idx];
      if (orig.size === undefined) delete layout[idx].size;
      else layout[idx].size = orig.size;
      const box = computeKeyBox(layout[idx], bounds);
      const anchor = b.resizeAnchors[k];
      const x = anchor.cx - box.width / 2;
      const y = anchor.cy - box.height / 2;
      if (x < minL) minL = x;
      if (x + box.width > maxR) maxR = x + box.width;
      if (y < minT) minT = y;
      if (y + box.height > maxB) maxB = y + box.height;
      proposed.push({idx, x, y, width: box.width, height: box.height, radius: box.radius});
    }
    let shiftX = 0;
    if (minL < 0) shiftX = -minL;
    else if (maxR > bounds.width) shiftX = bounds.width - maxR;
    let shiftY = 0;
    if (minT < 0) shiftY = -minT;
    else if (maxB > bounds.height) shiftY = bounds.height - maxB;

    for (const entry of proposed) {
      const nextRect = {
        x: clamp(entry.x + shiftX, 0, Math.max(0, bounds.width - entry.width)),
        y: clamp(entry.y + shiftY, 0, Math.max(0, bounds.height - entry.height)),
        width: entry.width,
        height: entry.height,
        radius: entry.radius,
      };
      layout[entry.idx].position = normalizePlacement(nextRect, bounds);
      renderedRects[entry.idx] = nextRect;
    }
    b.resizeAnchors = computeAnchorsFromRects(b.targetIndices, renderedRects);
  }

  for (const idx of b.targetIndices) {
    const node = renderedNodes[idx];
    if (node) applyNodeVisualStyle(node, layout[idx], renderedRects[idx], idx);
  }
  b.maxPlaceableSize = computeMaxPlaceableSize(
    b.snapshotLayout,
    b.targetIndices,
    b.resizeAnchors,
    bounds,
    {moveTouched: b.moveTouched, origAutoOverlapPairs: b.origAutoOverlapPairs}
  );
  syncBatchPanelUI();
  updateBatchHullUI();
  announce('已还原各按键原有大小');
}

function applyBatchOpacityPreview(pctRaw) {
  if (!isBatchAdjusting()) return;
  const b = batchState;
  const pct = clamp(Math.round(Number(pctRaw)), 0, 100);
  const nextOpacity = Number((pct / 100).toFixed(3));
  b.opacityTouched = true;
  b.opacityPct = pct;

  for (const idx of b.targetIndices) {
    layout[idx].opacity = nextOpacity;
    const node = renderedNodes[idx];
    if (node && renderedRects[idx]) {
      applyNodeVisualStyle(node, layout[idx], renderedRects[idx], idx);
    }
  }
  syncBatchPanelUI();
}

function resetBatchOpacityToOriginal() {
  if (!isBatchAdjusting() || !batchState.opacityTouched) return;
  const b = batchState;
  b.opacityTouched = false;
  for (const idx of b.targetIndices) {
    const orig = b.snapshotLayout[idx];
    if (orig.opacity === undefined) delete layout[idx].opacity;
    else layout[idx].opacity = orig.opacity;
    const node = renderedNodes[idx];
    if (node && renderedRects[idx]) {
      applyNodeVisualStyle(node, layout[idx], renderedRects[idx], idx);
    }
  }
  syncBatchPanelUI();
  announce('已还原各按键原有不透明度');
}

function resetBatchPositionToOriginal() {
  if (!isBatchAdjusting() || !batchState.moveTouched) return;
  const b = batchState;
  const bounds = ensureRenderedRectsSynced();
  b.moveTouched = false;
  b.totalShiftX = 0;
  b.totalShiftY = 0;
  hideBatchEdgeGlows();

  for (const idx of b.targetIndices) {
    const orig = b.snapshotLayout[idx];
    if (hasExplicitPosition(orig)) layout[idx].position = {...orig.position};
    else delete layout[idx].position;
  }

  const baseRects = resolveAllRects(b.snapshotLayout, bounds);
  b.resizeAnchors = computeAnchorsFromRects(b.targetIndices, baseRects);
  b.origAutoOverlapPairs = countAutoOverlapPairs(b.snapshotLayout, b.targetIndices, baseRects);
  b.origOverlapPairs = countOverlappingPairs(b.targetIndices.map(idx => baseRects[idx]).filter(Boolean));
  b.maxPlaceableSize = computeMaxPlaceableSize(
    b.snapshotLayout,
    b.targetIndices,
    b.resizeAnchors,
    bounds,
    {moveTouched: false, origAutoOverlapPairs: b.origAutoOverlapPairs}
  );

  if (b.sizeTouched) {
    applyBatchSizePreview(b.sizeValue);
  } else {
    for (const idx of b.targetIndices) {
      renderedRects[idx] = baseRects[idx];
      const node = renderedNodes[idx];
      if (node) applyNodeVisualStyle(node, layout[idx], baseRects[idx], idx);
    }
    syncBatchPanelUI();
    updateBatchHullUI();
  }
  announce('已还原整组原有位置');
}

function nudgeBatchGroup(dx, dy) {
  if (!isBatchAdjusting()) return;
  const b = batchState;
  const bounds = ensureRenderedRectsSynced();
  const startRects = b.targetIndices.map(idx => ({...renderedRects[idx]}));
  const shiftBounds = computeCommonShiftBounds(startRects, bounds);
  const tx = clamp(dx, shiftBounds.txMin, shiftBounds.txMax);
  const ty = clamp(dy, shiftBounds.tyMin, shiftBounds.tyMax);

  const hit = {
    left: dx < shiftBounds.txMin - 0.5,
    right: dx > shiftBounds.txMax + 0.5,
    top: dy < shiftBounds.tyMin - 0.5,
    bottom: dy > shiftBounds.tyMax + 0.5,
  };
  const hitAny = hit.left || hit.right || hit.top || hit.bottom;
  showBatchEdgeGlows(hit);
  if (hitAny) {
    pulseHaptic(6);
    window.setTimeout(() => {
      if (isBatchAdjusting() && !activeGesture) hideBatchEdgeGlows();
    }, 520);
  }

  if (Math.abs(tx) < 0.01 && Math.abs(ty) < 0.01) {
    showToast('已触及画面边界，保持整组相对位置');
    return;
  }

  for (let k = 0; k < b.targetIndices.length; k++) {
    const idx = b.targetIndices[k];
    const moved = {
      ...startRects[k],
      x: startRects[k].x + tx,
      y: startRects[k].y + ty,
    };
    const box = computeKeyBox(layout[idx], bounds);
    layout[idx].position = normalizePlacement(
      {x: moved.x, y: moved.y, width: box.width, height: box.height},
      bounds
    );
    renderedRects[idx] = moved;
    const node = renderedNodes[idx];
    if (node) {
      node.style.setProperty('--x', `${moved.x}px`);
      node.style.setProperty('--y', `${moved.y}px`);
    }
  }

  b.moveTouched = true;
  b.totalShiftX += tx;
  b.totalShiftY += ty;
  b.resizeAnchors = computeAnchorsFromRects(b.targetIndices, renderedRects);
  b.maxPlaceableSize = computeMaxPlaceableSize(
    b.snapshotLayout,
    b.targetIndices,
    b.resizeAnchors,
    bounds,
    {moveTouched: true, origAutoOverlapPairs: b.origAutoOverlapPairs}
  );
  syncBatchPanelUI();
  updateBatchHullUI();
  if (hitAny) {
    announce('已触及画面边界，整组保持相对位置');
  }
}

batchSizeSliderEl.addEventListener('input', () => {
  applyBatchSizePreview(batchSizeSliderEl.value);
});

batchSizeResetBtn.addEventListener('click', resetBatchSizeToOriginal);

batchOpacitySliderEl.addEventListener('input', () => {
  applyBatchOpacityPreview(batchOpacitySliderEl.value);
});

batchOpacityResetBtn.addEventListener('click', resetBatchOpacityToOriginal);

batchOpacityVisibleBtn.addEventListener('click', () => {
  applyBatchOpacityPreview(Math.round(DEFAULT_KEY_OPACITY * 100));
});

batchMoveResetBtn.addEventListener('click', resetBatchPositionToOriginal);

batchNudgeBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    nudgeBatchGroup(Number(btn.dataset.nudgeX || 0), Number(btn.dataset.nudgeY || 0));
  });
});

batchDockFlipBtn.addEventListener('click', () => {
  if (!isBatchAdjusting()) return;
  const current = batchPanelEl.dataset.dock === 'top' ? 'top' : 'bottom';
  batchState.manualDock = current === 'top' ? 'bottom' : 'top';
  batchPanelEl.dataset.dock = batchState.manualDock;
});

batchCancelBtn.addEventListener('click', () => cancelBatchAdjust('cancel'));
batchConfirmBtn.addEventListener('click', confirmBatchAdjust);

// 确保当前调节中的键已锁定二维坐标，避免调节大小时位置意外偏移
function ensureItemHasPosition(index) {
  const item = layout[index];
  if (!item || item.position) return;
  const bounds = getOverlayBounds();
  const rect = renderedRects[index];
  if (rect) {
    item.position = normalizePlacement(rect, bounds);
  }
}

// 大小滑块实时预览（24~180 px）
sizeSliderEl.addEventListener('input', () => {
  if (!isEditing || selectedIndex < 0 || !layout[selectedIndex]) return;
  const nextSize = clampSize(Number(sizeSliderEl.value));
  ensureItemHasPosition(selectedIndex);
  layout[selectedIndex].size = nextSize;
  inspectorDirty = true;

  sizeValueEl.textContent = `${nextSize} px`;
  setSliderProgress(sizeSliderEl);

  const bounds = getOverlayBounds();
  const box = computeKeyBox(layout[selectedIndex], bounds);
  const pt = projectPlacement(layout[selectedIndex].position, {width: box.width, height: box.height}, bounds);
  const nextRect = {x: pt.x, y: pt.y, width: box.width, height: box.height, radius: box.radius};
  renderedRects[selectedIndex] = nextRect;
  const node = renderedNodes[selectedIndex];
  if (node) applyNodeVisualStyle(node, layout[selectedIndex], nextRect, selectedIndex);
});

sizeSliderEl.addEventListener('change', () => {
  if (!isEditing || selectedIndex < 0 || !layout[selectedIndex]) return;
  flushInspectorIfDirty();
  announce(`已将“${layout[selectedIndex].label}”大小设为 ${sizeSliderEl.value} 像素`);
});

// 不透明度滑块实时预览（0% 不可见 ~ 100% 完全可见，0% 时编辑线框自动高亮）
opacitySliderEl.addEventListener('input', () => {
  if (!isEditing || selectedIndex < 0 || !layout[selectedIndex]) return;
  const pct = clamp(Math.round(Number(opacitySliderEl.value)), 0, 100);
  const nextOpacity = Number((pct / 100).toFixed(3));
  layout[selectedIndex].opacity = nextOpacity;
  inspectorDirty = true;

  opacityValueEl.textContent = formatOpacityLabel(nextOpacity);
  setSliderProgress(opacitySliderEl);
  opacityRestoreBtn.hidden = pct >= 20;

  const node = renderedNodes[selectedIndex];
  if (node && renderedRects[selectedIndex]) {
    applyNodeVisualStyle(node, layout[selectedIndex], renderedRects[selectedIndex], selectedIndex);
  }
});

opacitySliderEl.addEventListener('change', () => {
  if (!isEditing || selectedIndex < 0 || !layout[selectedIndex]) return;
  flushInspectorIfDirty();
  announce(`已将“${layout[selectedIndex].label}”不透明度设为 ${opacitySliderEl.value}%`);
});

// 不可见 / 低不透明度一键恢复可见
opacityRestoreBtn.addEventListener('click', () => {
  if (!isEditing || selectedIndex < 0 || !layout[selectedIndex]) return;
  layout[selectedIndex].opacity = DEFAULT_KEY_OPACITY;
  inspectorDirty = true;
  flushInspectorIfDirty();
  if (renderedNodes[selectedIndex] && renderedRects[selectedIndex]) {
    applyNodeVisualStyle(
      renderedNodes[selectedIndex],
      layout[selectedIndex],
      renderedRects[selectedIndex],
      selectedIndex
    );
  }
  syncInspectorFields();
  showToast(`已恢复“${layout[selectedIndex].label}”可见`);
});

if (sensitivitySliderEl) {
  sensitivitySliderEl.addEventListener('input', () => {
    const sens = saveJoystickSensitivity(Number(sensitivitySliderEl.value) / 100);
    sensitivityValueEl.textContent = `${sens.toFixed(2)}×`;
    setSliderProgress(sensitivitySliderEl);
    if (sensitivityResetBtn) {
      sensitivityResetBtn.hidden = Math.abs(sens - DEFAULT_JOYSTICK_SENSITIVITY) < 0.01;
    }
  });
}

if (sensitivityResetBtn) {
  sensitivityResetBtn.addEventListener('click', () => {
    const sens = saveJoystickSensitivity(DEFAULT_JOYSTICK_SENSITIVITY);
    if (sensitivitySliderEl) {
      sensitivitySliderEl.value = String(Math.round(sens * 100));
      setSliderProgress(sensitivitySliderEl);
    }
    if (sensitivityValueEl) sensitivityValueEl.textContent = `${sens.toFixed(2)}×`;
    sensitivityResetBtn.hidden = true;
    showToast(`鼠标灵敏度已恢复默认（${sens.toFixed(2)}×）`);
  });
}

window.addEventListener('folddesk:sensitivity-change', () => {
  if (isEditing && selectedIndex >= 0 && layout[selectedIndex]) {
    syncInspectorFields();
  }
});

inspEditBtn.addEventListener('click', () => {
  if (selectedIndex >= 0 && layout[selectedIndex]) {
    flushInspectorIfDirty();
    openKeyDialog(selectedIndex, inspEditBtn);
  }
});

inspDupBtn.addEventListener('click', () => {
  if (selectedIndex >= 0 && layout[selectedIndex]) {
    duplicateKeyItem(selectedIndex);
  }
});

inspDelBtn.addEventListener('click', () => {
  if (selectedIndex >= 0 && layout[selectedIndex]) {
    deleteKeyItem(selectedIndex);
  }
});

inspCloseBtn.addEventListener('click', () => selectKey(-1));

// ---------------------------------------------------------------------------
// 二维自由拖动、实时边缘/相邻/同轴等间距吸附、以及手势取消
// ---------------------------------------------------------------------------

function hideSnapGuides() {
  guideXEl.hidden = true;
  guideYEl.hidden = true;
  snapSpacingLayerEl.hidden = true;
  snapSpacingLayerEl.replaceChildren();
  snapReadoutEl.hidden = true;
  snapReadoutEl.textContent = '';
}

function appendSpacingGuideSpans(fragment, spacingGuide, bounds) {
  if (!spacingGuide || !Array.isArray(spacingGuide.spans) || !spacingGuide.spans.length) return;
  const isHorizontal = spacingGuide.axis === 'x';
  const labelText = `${Math.round(spacingGuide.gap)}px`;
  const bandCenter = spacingGuide.band ? spacingGuide.band.center : 0;

  for (const span of spacingGuide.spans) {
    const rawFrom = Math.min(span.from, span.to);
    const rawTo = Math.max(span.from, span.to);
    const len = Math.max(2, rawTo - rawFrom);

    const elSpan = document.createElement('div');
    elSpan.className = 'snap-spacing-span ' + (isHorizontal ? 'is-horizontal' : 'is-vertical');
    if (isHorizontal) {
      elSpan.style.setProperty('--span-x', `${clamp(rawFrom, 0, bounds.width)}px`);
      elSpan.style.setProperty('--span-y', `${clamp(bandCenter, 10, Math.max(10, bounds.height - 10))}px`);
      elSpan.style.setProperty('--span-len', `${len}px`);
    } else {
      elSpan.style.setProperty('--span-x', `${clamp(bandCenter, 10, Math.max(10, bounds.width - 10))}px`);
      elSpan.style.setProperty('--span-y', `${clamp(rawFrom, 0, bounds.height)}px`);
      elSpan.style.setProperty('--span-len', `${len}px`);
    }

    const pill = document.createElement('span');
    pill.className = 'snap-spacing-pill';
    pill.textContent = labelText;
    elSpan.append(pill);
    fragment.append(elSpan);
  }
}

function showSnapGuides(guides, bounds, readoutText, spacing) {
  if (guides && guides.x !== null && Number.isFinite(guides.x)) {
    const gx = clamp(guides.x, 0, Math.max(0, bounds.width - 1.5));
    guideXEl.style.transform = `translate3d(${gx}px, 0, 0)`;
    guideXEl.hidden = false;
  } else {
    guideXEl.hidden = true;
  }

  if (guides && guides.y !== null && Number.isFinite(guides.y)) {
    const gy = clamp(guides.y, 0, Math.max(0, bounds.height - 1.5));
    guideYEl.style.transform = `translate3d(0, ${gy}px, 0)`;
    guideYEl.hidden = false;
  } else {
    guideYEl.hidden = true;
  }

  if (spacing && (spacing.x || spacing.y)) {
    const frag = document.createDocumentFragment();
    if (spacing.x) appendSpacingGuideSpans(frag, spacing.x, bounds);
    if (spacing.y) appendSpacingGuideSpans(frag, spacing.y, bounds);
    snapSpacingLayerEl.replaceChildren(frag);
    snapSpacingLayerEl.hidden = false;
  } else {
    snapSpacingLayerEl.hidden = true;
    snapSpacingLayerEl.replaceChildren();
  }

  if (readoutText) {
    snapReadoutEl.textContent = readoutText;
    snapReadoutEl.hidden = false;
  } else {
    snapReadoutEl.hidden = true;
  }
}

function releaseGestureCapture(gesture) {
  if (!gesture?.captureEl) return;
  try {
    if (gesture.captureEl.hasPointerCapture(gesture.pointerId)) {
      gesture.captureEl.releasePointerCapture(gesture.pointerId);
    }
  } catch {
    /* Already released. */
  }
}

function cancelActiveGesture() {
  if (!activeGesture) return;
  const g = activeGesture;
  activeGesture = null;
  releaseGestureCapture(g);
  hideSnapGuides();
  appEl.dataset.dragging = 'false';

  if (g.type === 'batch-drag') {
    hideBatchEdgeGlows();
    for (let k = 0; k < g.targetIndices.length; k++) {
      const idx = g.targetIndices[k];
      const startRect = g.startRects[k];
      const node = renderedNodes[idx];
      if (node) {
        node.dataset.dragging = 'false';
        node.classList.add('is-settling');
        node.style.setProperty('--x', `${startRect.x}px`);
        node.style.setProperty('--y', `${startRect.y}px`);
        window.setTimeout(() => node.classList.remove('is-settling'), 260);
      }
      renderedRects[idx] = {...startRect};
    }
    updateBatchHullUI();
    return;
  }

  const node = renderedNodes[g.index];
  if (g.type === 'drag') {
    if (node) {
      node.dataset.dragging = 'false';
      node.dataset.snapped = 'false';
      node.dataset.spacingSnapped = 'false';
      node.classList.add('is-settling');
      node.style.setProperty('--x', `${g.startRect.x}px`);
      node.style.setProperty('--y', `${g.startRect.y}px`);
      renderedRects[g.index] = {...g.startRect};
      window.setTimeout(() => node.classList.remove('is-settling'), 260);
    }
  }
}

keyOverlayEl.addEventListener('pointerdown', event => {
  if (!isEditing) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;

  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  // 0) 统一调整态：拖动画面任意位置实现整组二维平移（涵盖当前画面全部可见键，触边整体夹紧）
  if (isBatchAdjusting()) {
    event.preventDefault();
    cancelActiveGesture();

    const bounds = ensureRenderedRectsSynced();
    const targetIndices = batchState.targetIndices;
    const startRects = targetIndices.map(idx => ({...renderedRects[idx]}));
    if (!startRects.length) return;

    const shiftBounds = computeCommonShiftBounds(startRects, bounds);
    let minX = Infinity;
    let minY = Infinity;
    let maxR = -Infinity;
    let maxB = -Infinity;
    for (const r of startRects) {
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.x + r.width > maxR) maxR = r.x + r.width;
      if (r.y + r.height > maxB) maxB = r.y + r.height;
    }

    activeGesture = {
      type: 'batch-drag',
      pointerId: event.pointerId,
      captureEl: keyOverlayEl,
      startClientX: event.clientX,
      startClientY: event.clientY,
      bounds,
      targetIndices: [...targetIndices],
      startRects,
      shiftBounds,
      hullStart: {x: minX, y: minY, width: maxR - minX, height: maxB - minY},
      lastTx: 0,
      lastTy: 0,
      hitEdge: false,
      moved: false,
      wasSnappedX: false,
      wasSnappedY: false,
    };

    try {
      keyOverlayEl.setPointerCapture(event.pointerId);
    } catch {
      /* Synthetic event. */
    }
    return;
  }

  // 1) 拖动按键全部区域（含四角与热区）仅进行 2D 移动摆放
  const itemNode = target.closest('.pad-item');
  if (!itemNode) return;
  const index = Number(itemNode.dataset.index);
  if (Number.isNaN(index) || !layout[index] || !renderedRects[index]) return;

  event.preventDefault();
  cancelActiveGesture();

  const bounds = ensureRenderedRectsSynced();
  const startRect = {...renderedRects[index]};
  const otherRects = renderedRects
    .filter((_, idx) => idx !== index)
    .map(r => ({x: r.x, y: r.y, width: r.width, height: r.height}));

  activeGesture = {
    type: 'drag',
    pointerId: event.pointerId,
    index,
    captureEl: itemNode,
    startClientX: event.clientX,
    startClientY: event.clientY,
    startRect,
    currentRect: {...startRect},
    otherRects,
    bounds,
    moved: false,
    wasSnappedX: false,
    wasSnappedY: false,
    wasSpacingX: false,
    wasSpacingY: false,
  };

  try {
    itemNode.setPointerCapture(event.pointerId);
  } catch {
    /* Synthetic event. */
  }
});

window.addEventListener('pointermove', event => {
  if (!activeGesture || event.pointerId !== activeGesture.pointerId) return;
  const g = activeGesture;

  if (g.type === 'batch-drag') {
    const dx = event.clientX - g.startClientX;
    const dy = event.clientY - g.startClientY;

    if (!g.moved) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) return;
      g.moved = true;
      appEl.dataset.dragging = 'true';
      for (const idx of g.targetIndices) {
        const node = renderedNodes[idx];
        if (node) {
          node.classList.remove('is-settling');
          node.dataset.dragging = 'true';
        }
      }
    }

    const bounds = g.bounds;
    const {txMin, txMax, tyMin, tyMax} = g.shiftBounds;
    let tx = clamp(dx, txMin, txMax);
    let ty = clamp(dy, tyMin, tyMax);

    const hit = {
      left: dx < txMin - 0.5,
      right: dx > txMax + 0.5,
      top: dy < tyMin - 0.5,
      bottom: dy > tyMax + 0.5,
    };
    const hitX = hit.left || hit.right;
    const hitY = hit.top || hit.bottom;
    const atEdgeX = hitX || (txMax - txMin >= 1 && (dx <= txMin + 0.5 || dx >= txMax - 0.5));
    const atEdgeY = hitY || (tyMax - tyMin >= 1 && (dy <= tyMin + 0.5 || dy >= tyMax - 0.5));

    let guideX = null;
    let guideY = null;
    // 用户拖至或越过该轴边界时，以共同可行极值优先（允许真正靠边），不让中心吸附抢回；另一轴仍正常吸附
    if (!atEdgeX) {
      const centerSnapTx = bounds.width / 2 - (g.hullStart.x + g.hullStart.width / 2);
      if (centerSnapTx >= txMin && centerSnapTx <= txMax && Math.abs(tx - centerSnapTx) <= SNAP_THRESHOLD) {
        tx = centerSnapTx;
        guideX = bounds.width / 2;
      }
    }
    if (!atEdgeY) {
      const centerSnapTy = bounds.height / 2 - (g.hullStart.y + g.hullStart.height / 2);
      if (centerSnapTy >= tyMin && centerSnapTy <= tyMax && Math.abs(ty - centerSnapTy) <= SNAP_THRESHOLD) {
        ty = centerSnapTy;
        guideY = bounds.height / 2;
      }
    }

    const snappedX = guideX !== null;
    const snappedY = guideY !== null;
    if ((snappedX && !g.wasSnappedX) || (snappedY && !g.wasSnappedY)) {
      pulseHaptic(6);
    }
    g.wasSnappedX = snappedX;
    g.wasSnappedY = snappedY;

    const hitAny = hitX || hitY;
    g.hitEdge = hitAny;
    showBatchEdgeGlows(hit);

    g.lastTx = tx;
    g.lastTy = ty;

    for (let k = 0; k < g.targetIndices.length; k++) {
      const idx = g.targetIndices[k];
      const sr = g.startRects[k];
      const moved = {...sr, x: sr.x + tx, y: sr.y + ty};
      renderedRects[idx] = moved;
      const node = renderedNodes[idx];
      if (node) {
        node.style.setProperty('--x', `${moved.x}px`);
        node.style.setProperty('--y', `${moved.y}px`);
      }
    }

    updateBatchHullUI();

    const readout = hitAny
      ? `已触边 · 整组保持相对位置 (${Math.round(tx) >= 0 ? '+' : ''}${Math.round(tx)}, ${Math.round(ty) >= 0 ? '+' : ''}${Math.round(ty)})`
      : snappedX || snappedY
        ? `整组居中对齐 · ${Math.round(tx) >= 0 ? '+' : ''}${Math.round(tx)}, ${Math.round(ty) >= 0 ? '+' : ''}${Math.round(ty)}`
        : `整组平移 ${Math.round(tx) >= 0 ? '+' : ''}${Math.round(tx)}, ${Math.round(ty) >= 0 ? '+' : ''}${Math.round(ty)} px`;
    showSnapGuides({x: guideX, y: guideY}, bounds, readout);
    return;
  }

  if (g.type === 'drag') {
    const dx = event.clientX - g.startClientX;
    const dy = event.clientY - g.startClientY;

    if (!g.moved) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) return;
      g.moved = true;
      flushInspectorIfDirty();
      appEl.dataset.dragging = 'true';
      const node = renderedNodes[g.index];
      if (node) {
        node.classList.remove('is-settling');
        node.dataset.dragging = 'true';
      }
    }

    const bounds = getOverlayBounds();
    const proposed = {
      x: g.startRect.x + dx,
      y: g.startRect.y + dy,
      width: g.startRect.width,
      height: g.startRect.height,
    };

    const snapped = snapPlacement(proposed, bounds, g.otherRects, SNAP_THRESHOLD);
    const snappedX = snapped.guides.x !== null;
    const snappedY = snapped.guides.y !== null;
    const spacingX = snapped.spacing?.x || null;
    const spacingY = snapped.spacing?.y || null;
    const spacedX = Boolean(spacingX);
    const spacedY = Boolean(spacingY);

    if (
      (snappedX && !g.wasSnappedX) ||
      (snappedY && !g.wasSnappedY) ||
      (spacedX && !g.wasSpacingX) ||
      (spacedY && !g.wasSpacingY)
    ) {
      pulseHaptic(6);
    }
    g.wasSnappedX = snappedX;
    g.wasSnappedY = snappedY;
    g.wasSpacingX = spacedX;
    g.wasSpacingY = spacedY;

    g.currentRect = {
      x: snapped.x,
      y: snapped.y,
      width: g.startRect.width,
      height: g.startRect.height,
      radius: g.startRect.radius,
    };
    renderedRects[g.index] = g.currentRect;

    const node = renderedNodes[g.index];
    if (node) {
      node.style.setProperty('--x', `${snapped.x}px`);
      node.style.setProperty('--y', `${snapped.y}px`);
      node.dataset.snapped = String(snappedX || snappedY || spacedX || spacedY);
      node.dataset.spacingSnapped = String(spacedX || spacedY);
    }

    const rx = Math.round(snapped.x);
    const ry = Math.round(snapped.y);
    let readout = `${rx}, ${ry}`;
    if (spacedX && spacedY) {
      readout = `等距 ${Math.round(spacingX.gap)}×${Math.round(spacingY.gap)}px · ${rx}, ${ry}`;
    } else if (spacedX) {
      readout = `水平等距 ${Math.round(spacingX.gap)}px${snappedY ? ' · 已对齐' : ''} · ${rx}, ${ry}`;
    } else if (spacedY) {
      readout = `垂直等距 ${Math.round(spacingY.gap)}px${snappedX ? ' · 已对齐' : ''} · ${rx}, ${ry}`;
    } else if (snappedX || snappedY) {
      readout = `已吸附对齐 · ${rx}, ${ry}`;
    }
    showSnapGuides(snapped.guides, bounds, readout, snapped.spacing);
    return;
  }
});

function finishGesture(event, cancelled) {
  if (!activeGesture || event.pointerId !== activeGesture.pointerId) return;
  if (cancelled) {
    cancelActiveGesture();
    return;
  }

  const g = activeGesture;
  activeGesture = null;
  releaseGestureCapture(g);
  hideSnapGuides();
  appEl.dataset.dragging = 'false';

  if (g.type === 'batch-drag') {
    hideBatchEdgeGlows();
    for (const idx of g.targetIndices) {
      const node = renderedNodes[idx];
      if (node) {
        node.dataset.dragging = 'false';
      }
    }
    if (g.moved && isBatchAdjusting() && (Math.abs(g.lastTx) >= 0.01 || Math.abs(g.lastTy) >= 0.01)) {
      const bounds = g.bounds;
      for (let k = 0; k < g.targetIndices.length; k++) {
        const idx = g.targetIndices[k];
        const moved = renderedRects[idx];
        const box = computeKeyBox(layout[idx], bounds);
        layout[idx].position = normalizePlacement(
          {x: moved.x, y: moved.y, width: box.width, height: box.height},
          bounds
        );
      }
      batchState.moveTouched = true;
      batchState.totalShiftX += g.lastTx;
      batchState.totalShiftY += g.lastTy;
      batchState.resizeAnchors = computeAnchorsFromRects(batchState.targetIndices, renderedRects);
      batchState.maxPlaceableSize = computeMaxPlaceableSize(
        batchState.snapshotLayout,
        batchState.targetIndices,
        batchState.resizeAnchors,
        bounds,
        {moveTouched: true, origAutoOverlapPairs: batchState.origAutoOverlapPairs}
      );
      syncBatchPanelUI();
      updateBatchHullUI();
      if (g.hitEdge) {
        showToast('已触及画面边界，整组保持相对位置');
      }
      announce('已预览整组平移，点确认保存后生效');
    } else if (isBatchAdjusting()) {
      if (g.moved && g.hitEdge) {
        showToast('已触及画面边界，保持整组相对位置');
      }
      updateBatchHullUI();
    }
    return;
  }

  const node = renderedNodes[g.index];
  if (node) {
    node.dataset.dragging = 'false';
    node.dataset.snapped = 'false';
    node.dataset.spacingSnapped = 'false';
  }

  if (g.type === 'drag') {
    if (!g.moved) {
      // 纯点按：选中按键弹出实时调节器
      selectKey(g.index);
      return;
    }

    const bounds = getOverlayBounds();
    const normalized = normalizePlacement(g.currentRect, bounds);
    const next = cloneLayout(layout);
    if (next[g.index]) {
      next[g.index].position = normalized;
    }

    if (node) {
      node.classList.add('is-settling');
      window.setTimeout(() => node.classList.remove('is-settling'), 260);
    }

    selectedIndex = g.index;
    if (persistLayout(next, {rerender: false})) {
      reprojectOverlay();
      syncEditChrome();
      announce(`已固定“${layout[g.index]?.label || ''}”的位置`);
    } else {
      renderOverlay();
    }
    return;
  }
}

window.addEventListener('pointerup', event => finishGesture(event, false));
window.addEventListener('pointercancel', event => finishGesture(event, true));
window.addEventListener('blur', () => { activeTapButtons.clear(); cancelActiveGesture(); cancelDockDrag(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { activeTapButtons.clear(); cancelActiveGesture(); cancelDockDrag(); }
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (dockDrag) {
      event.preventDefault();
      cancelDockDrag();
      return;
    }
    if (activeGesture) {
      event.preventDefault();
      cancelActiveGesture();
      return;
    }
    if (isBatchAdjusting() && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      cancelBatchAdjust('escape');
      return;
    }
  }

  if (isBatchAdjusting() && !activeGesture && !document.querySelector('dialog[open]')) {
    const activeTag = document.activeElement?.tagName;
    if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA' && activeTag !== 'SELECT') {
      const step = event.shiftKey ? 1 : 8;
      if (event.key === 'ArrowLeft') { event.preventDefault(); nudgeBatchGroup(-step, 0); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); nudgeBatchGroup(step, 0); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); nudgeBatchGroup(0, -step); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); nudgeBatchGroup(0, step); }
    }
  }
});

window.addEventListener('pagehide', () => {
  if (isBatchAdjusting()) {
    restoreBatchSnapshotInternal();
  }
});

// Chain Android system Back button dismissal cleanly (after open <dialog> & live drawer)
const prevDismissDialog = window.foldDeskDismissDialog;
window.foldDeskDismissDialog = () => {
  if (typeof prevDismissDialog === 'function' && prevDismissDialog()) return true;
  const fdlDrawer = document.getElementById('fdl-drawer-layer');
  if (fdlDrawer && !fdlDrawer.hidden) return false;
  if (isBatchAdjusting()) {
    cancelBatchAdjust('back');
    return true;
  }
  return false;
};

// ---------------------------------------------------------------------------
// 增、改、复制、重排、删除按键（全部严格保留 position / size / opacity）
// ---------------------------------------------------------------------------

function duplicateKeyItem(index) {
  if (index < 0 || index >= layout.length) return;
  if (layout.length >= MAX_KEYS_COUNT) {
    showToast(`最多可放置 ${MAX_KEYS_COUNT} 个按键`, true);
    return;
  }

  flushInspectorIfDirty();
  const bounds = getOverlayBounds();
  const src = layout[index];
  const srcRect = renderedRects[index] || resolveAllRects(layout, bounds)[index];
  const copy = cloneKeyItem(src);

  // 错开 20px 以便一眼区分副本，同时通过 normalizePlacement 保留在画布边界内
  const offsetX = srcRect.x + 20 + srcRect.width <= bounds.width ? srcRect.x + 20 : Math.max(0, srcRect.x - 20);
  const offsetY = srcRect.y + 20 + srcRect.height <= bounds.height ? srcRect.y + 20 : Math.max(0, srcRect.y - 20);
  copy.position = normalizePlacement(
    {x: offsetX, y: offsetY, width: srcRect.width, height: srcRect.height},
    bounds
  );

  const next = cloneLayout(layout);
  next.splice(index + 1, 0, copy);
  const newIndex = index + 1;

  if (persistLayout(next)) {
    selectedIndex = newIndex;
    syncEditChrome();
    triggerBeacon([newIndex]);
    showToast(`已复制“${copy.label}”，拖动即可调整位置`);
    announce(`已复制“${copy.label}”`);
  }
}

function deleteKeyItem(index) {
  if (index < 0 || index >= layout.length) return;
  flushInspectorIfDirty();
  const removed = layout[index];
  const next = cloneLayout(layout);
  next.splice(index, 1);

  if (selectedIndex === index) {
    selectedIndex = -1;
  } else if (selectedIndex > index) {
    selectedIndex -= 1;
  }

  if (persistLayout(next)) {
    showToast(`已删除“${removed.label}”`);
    announce(`已删除“${removed.label}”`);
    if (keysListDialog.open) renderKeysInventory();
  }
}

function reorderKeyItem(fromIndex, toIndex) {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= layout.length ||
    toIndex >= layout.length ||
    fromIndex === toIndex
  ) {
    return;
  }
  flushInspectorIfDirty();
  const next = cloneLayout(layout);
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);

  if (selectedIndex === fromIndex) {
    selectedIndex = toIndex;
  } else if (fromIndex < selectedIndex && toIndex >= selectedIndex) {
    selectedIndex -= 1;
  } else if (fromIndex > selectedIndex && toIndex <= selectedIndex) {
    selectedIndex += 1;
  }

  if (persistLayout(next)) {
    announce(`已将“${moved.label}”调整至第 ${toIndex + 1} 层`);
    if (keysListDialog.open) renderKeysInventory();
  }
}

// ---------------------------------------------------------------------------
// 添加 / 修改按键弹窗（单键 / 1~4 组合键 / 方向控件 / 鼠标控件）
// ---------------------------------------------------------------------------

function buildKeyPickerCategories() {
  const groups = [
    {title: '修饰键', ids: ['ControlLeft', 'ShiftLeft', 'AltLeft', 'MetaLeft']},
    {
      title: '常用功能',
      ids: ['Escape', 'Tab', 'Enter', 'Space', 'Backspace', 'Delete', 'PrintScreen', 'Insert', 'CapsLock'],
    },
    {
      title: '方向与导航',
      ids: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'],
    },
    {title: '字母 A–Z', ids: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(ch => 'Key' + ch)},
    {title: '数字 0–9', ids: [...'0123456789'].map(d => 'Digit' + d)},
    {title: '功能键 F1–F12', ids: Array.from({length: 12}, (_, i) => 'F' + (i + 1))},
    {
      title: '符号',
      ids: ['Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'Backquote'],
    },
  ];

  // 严格过滤，只保留 ctl.keyChoices 中真实存在的键盘键
  const validIds = new Set(keyboardChoices.map(c => c.id));
  const used = new Set();
  const result = [];

  for (const group of groups) {
    const items = group.ids.filter(id => validIds.has(id)).map(id => {
      used.add(id);
      return {id, label: keyLabelById.get(id) ?? id};
    });
    if (items.length > 0) result.push({title: group.title, items});
  }

  const remaining = keyboardChoices.filter(c => !used.has(c.id));
  if (remaining.length > 0) {
    result.push({title: '其他按键', items: remaining});
  }
  return result;
}

const keyPickerCategories = buildKeyPickerCategories();

function renderPresetsStrip() {
  const fragment = document.createDocumentFragment();
  for (const preset of QUICK_PRESETS) {
    if (!preset.keys.every(id => keyLabelById.has(id))) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset-chip';
    btn.textContent = `${preset.label} · ${formatChord(preset.keys, '+')}`;
    btn.addEventListener('click', () => {
      draftKeys = [...preset.keys];
      if (!userTouchedName || !keyNameInput.value.trim()) {
        keyNameInput.value = preset.label;
      }
      showKeyFormError('');
      renderDraftChordUI();
    });
    fragment.append(btn);
  }
  presetStripEl.replaceChildren(fragment);
}

function renderKeyPickerGrid() {
  const fragment = document.createDocumentFragment();
  const selectedSet = new Set(draftKeys);
  const full = draftKeys.length >= MAX_CHORD_LENGTH;

  for (const group of keyPickerCategories) {
    const section = document.createElement('div');
    section.className = 'picker-group';

    const title = document.createElement('span');
    title.className = 'picker-group-title';
    title.textContent = group.title;

    const grid = document.createElement('div');
    grid.className = 'picker-grid';

    for (const choice of group.items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-key';
      btn.textContent = choice.label;
      const isSelected = selectedSet.has(choice.id);
      btn.setAttribute('aria-pressed', String(isSelected));
      btn.disabled = !isSelected && full;

      btn.addEventListener('click', () => {
        showKeyFormError('');
        const idx = draftKeys.indexOf(choice.id);
        if (idx >= 0) {
          draftKeys.splice(idx, 1);
        } else if (draftKeys.length < MAX_CHORD_LENGTH) {
          draftKeys.push(choice.id);
        }
        if (!userTouchedName) {
          keyNameInput.value = suggestNameFromKeys(draftKeys);
        }
        renderDraftChordUI();
      });

      grid.append(btn);
    }

    section.append(title, grid);
    fragment.append(section);
  }

  keyPickerGroupsEl.replaceChildren(fragment);
}

function suggestNameFromKeys(keys) {
  if (!keys.length) return '';
  if (keys.length === 1) return keyLabelById.get(keys[0]) ?? keys[0];
  return formatChord(keys, '+').slice(0, MAX_LABEL_LENGTH);
}

function renderDraftChordUI() {
  chordCountTipEl.textContent = `${draftKeys.length} / ${MAX_CHORD_LENGTH}`;
  clearChordBtn.hidden = draftKeys.length === 0;

  if (draftKeys.length === 0) {
    const tip = document.createElement('span');
    tip.className = 'chord-empty-tip';
    tip.textContent = '点选下方按键组成单键或组合键';
    chordChipsEl.replaceChildren(tip);
  } else {
    const fragment = document.createDocumentFragment();
    draftKeys.forEach((id, idx) => {
      if (idx > 0) {
        const plus = document.createElement('span');
        plus.className = 'chord-plus';
        plus.textContent = '+';
        fragment.append(plus);
      }
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chord-chip';
      chip.setAttribute('aria-label', `移除 ${keyLabelById.get(id) ?? id}`);

      const text = document.createElement('span');
      text.textContent = keyLabelById.get(id) ?? id;
      const x = document.createElement('span');
      x.className = 'chord-chip-x';
      x.append(glyph('x','',16));
      chip.append(text, x);

      chip.addEventListener('click', () => {
        draftKeys.splice(idx, 1);
        if (!userTouchedName) {
          keyNameInput.value = suggestNameFromKeys(draftKeys);
        }
        renderDraftChordUI();
      });
      fragment.append(chip);
    });
    chordChipsEl.replaceChildren(fragment);
  }

  renderKeyPickerGrid();
}

function showKeyFormError(text) {
  if (!text) {
    keyFormErrorEl.hidden = true;
    keyFormErrorEl.textContent = '';
    return;
  }
  keyFormErrorEl.textContent = text;
  keyFormErrorEl.hidden = false;
}

function switchDialogTab(tab) {
  dialogTab = tab;
  showKeyFormError('');

  for (const btn of modeTabBtns) {
    btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
  }

  panelActionEl.hidden = tab !== 'action';
  panelKeyboardEl.hidden = tab !== 'keyboard';
  panelDirectionEl.hidden = tab !== 'direction';
  panelMouseEl.hidden = tab !== 'mouse';

  const isEdit = editingKeyIndex >= 0 && editingKeyIndex < layout.length;
  // 方向页点单键直接放置，屏幕动作新增页点卡片按钮直接放置；其余展示底部提交栏
  keyDialogFooterEl.hidden = tab === 'direction' || (tab === 'action' && !isEdit);
}

function syncMouseTilesUI() {
  for (const btn of mouseTileBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.mouseId === draftMouseId));
  }
}

function syncActionTilesUI() {
  for (const btn of actionTileBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.actionId === draftActionId));
  }
}

function openKeyDialog(index, triggerEl, preferredTab = null) {
  editingKeyIndex = index;
  keyDialogReturnFocus =
    triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  showKeyFormError('');

  const isEdit = index >= 0 && Boolean(layout[index]);
  keyDialogTitleEl.textContent = isEdit ? '修改按键' : '添加画面按键';
  keySaveBtn.textContent = isEdit ? '保存修改' : '放到画面上';

  // 批量快捷放置卡片仅在“新增”模式下展示
  dirBatchBlockEl.hidden = isEdit;
  mouseBatchBlockEl.hidden = isEdit;
  actionAddBlockEl.hidden = isEdit;
  actionEditBlockEl.hidden = !isEdit;
  updateActionDiscoveryUI();

  // 若底层无鼠标键 / 屏幕动作选项则隐藏对应页签
  const actionTab = keyDialog.querySelector('[data-tab="action"]');
  if (actionTab) actionTab.hidden = !hasScreenActionChoices;
  const mouseTab = keyDialog.querySelector('[data-tab="mouse"]');
  if (mouseTab) mouseTab.hidden = !hasMouseChoices;

  if (isEdit) {
    const item = layout[index];
    if (isScreenActionKey(item.keys) && hasScreenActionChoices) {
      draftActionId = item.keys[0];
      actionNameInput.value = item.label;
      userTouchedActionName = true;
      draftKeys = [];
      keyNameInput.value = item.label;
      userTouchedName = true;
      draftMouseId = 'MouseLeft';
      mouseNameInput.value = '左键';
      userTouchedMouseName = false;
      syncActionTilesUI();
      syncMouseTilesUI();
      renderDraftChordUI();
      switchDialogTab('action');
    } else if (isMouseKey(item.keys) && hasMouseChoices) {
      draftMouseId = item.keys[0];
      mouseNameInput.value = item.label;
      userTouchedMouseName = true;
      draftActionId = 'MouseMove';
      actionNameInput.value = '鼠标移动';
      userTouchedActionName = false;
      draftKeys = [];
      keyNameInput.value = item.label;
      userTouchedName = true;
      syncActionTilesUI();
      syncMouseTilesUI();
      renderDraftChordUI();
      switchDialogTab('mouse');
    } else {
      draftKeys = item.keys.filter(id => !MOUSE_KEY_IDS.has(id) && !SCREEN_ACTION_IDS.has(id)).slice(0, MAX_CHORD_LENGTH);
      keyNameInput.value = item.label;
      userTouchedName = true;
      draftMouseId = 'MouseLeft';
      mouseNameInput.value = '左键';
      userTouchedMouseName = false;
      draftActionId = 'MouseMove';
      actionNameInput.value = '鼠标移动';
      userTouchedActionName = false;
      syncActionTilesUI();
      syncMouseTilesUI();
      renderDraftChordUI();
      switchDialogTab('keyboard');
    }
  } else {
    draftKeys = [];
    keyNameInput.value = '';
    userTouchedName = false;
    draftMouseId = preferredTab === 'wheel' ? 'MouseWheel' : 'MouseLeft';
    mouseNameInput.value = MOUSE_LABELS[draftMouseId];
    userTouchedMouseName = false;
    draftActionId = 'MouseMove';
    actionNameInput.value = '鼠标移动';
    userTouchedActionName = false;
    syncActionTilesUI();
    syncMouseTilesUI();
    renderDraftChordUI();
    const {touchpadCount, keyboardCount} = getScreenActionCounts();
    const defaultAddTab =
      preferredTab || (hasScreenActionChoices && (!touchpadCount || !keyboardCount) ? 'action' : 'keyboard');
    switchDialogTab(defaultAddTab === 'wheel' ? 'mouse' : defaultAddTab);
    if (defaultAddTab === 'wheel' && mouseBatchBlockEl) mouseBatchBlockEl.hidden = true;
  }

  keyDialog.showModal();
  if (dialogTab === 'keyboard') {
    keyNameInput.focus();
  } else if (preferredTab === 'wheel' && !isEdit) {
    panelMouseEl.querySelector('[data-mouse-id="MouseWheel"]')?.focus({preventScroll:true});
  } else if (dialogTab === 'mouse') {
    mouseNameInput.focus();
  } else if (dialogTab === 'action' && isEdit) {
    actionNameInput.focus();
  }
}

modeTabBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    switchDialogTab(btn.dataset.tab || 'keyboard');
  });
});

keyNameInput.addEventListener('input', () => {
  userTouchedName = keyNameInput.value.trim().length > 0;
  showKeyFormError('');
});

mouseNameInput.addEventListener('input', () => {
  userTouchedMouseName = mouseNameInput.value.trim().length > 0;
  showKeyFormError('');
});

actionNameInput.addEventListener('input', () => {
  userTouchedActionName = actionNameInput.value.trim().length > 0;
  showKeyFormError('');
});

actionTileBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.actionId;
    if (!SCREEN_ACTION_IDS.has(id)) return;
    draftActionId = id;
    if (!userTouchedActionName) {
      actionNameInput.value = keyLabelById.get(id);
    }
    syncActionTilesUI();
    showKeyFormError('');
  });
});

if (mouseToTouchpadLink) {
  mouseToTouchpadLink.addEventListener('click', () => switchDialogTab('action'));
}

function buildActionEntry(actionId, bounds, existingRects) {
  const isTouch = actionId === 'MouseMove';
  const entry = {
    label: keyLabelById.get(actionId),
    keys: [actionId],
    size: isTouch ? DEFAULT_JOYSTICK_SIZE : actionId === 'PhoneImage' ? 96 : actionId === 'DesktopRecord' ? 84 : DEFAULT_KEYBOARD_SIZE,
    opacity: DEFAULT_KEY_OPACITY,
  };
  const box = computeKeyBox(entry, bounds);
  const spawn = findOpenSpawnRect(box, existingRects, bounds);
  entry.position = normalizePlacement(spawn, bounds);
  return {entry, rect: spawn};
}

addTouchpadBtn.addEventListener('click', () => {
  if (!hasScreenActionChoices) {
    showKeyFormError('当前配置不支持鼠标移动动作');
    return;
  }
  const bounds = getOverlayBounds();
  const {entry} = buildActionEntry('MouseMove', bounds, renderedRects);
  placeNewEntriesOnCanvas([entry], '「鼠标移动」圆形摇杆已放到画面上，拖动即可摆放');
});

addKeyboardBtn.addEventListener('click', () => {
  if (!hasScreenActionChoices) {
    showKeyFormError('当前配置不支持键盘动作');
    return;
  }
  const bounds = getOverlayBounds();
  const {entry} = buildActionEntry('VirtualKeyboard', bounds, renderedRects);
  placeNewEntriesOnCanvas([entry], '「键盘」已放到画面上，使用态点按唤出中文输入法');
});

document.getElementById('add-record-btn').addEventListener('click', () => {
  const {entry} = buildActionEntry('DesktopRecord', getOverlayBounds(), renderedRects);
  placeNewEntriesOnCanvas([entry], '「录屏」已加入，拖到顺手的位置即可');
});

document.getElementById('add-image-btn').addEventListener('click', () => {
  const {entry} = buildActionEntry('PhoneImage', getOverlayBounds(), renderedRects);
  placeNewEntriesOnCanvas([entry], '「图片视频」已加入，拖到顺手的位置即可');
});

addActionPairBtn.addEventListener('click', () => {
  if (!hasScreenActionChoices) {
    showKeyFormError('当前配置不支持屏幕动作');
    return;
  }
  const bounds = getOverlayBounds();
  const {touchpadCount, keyboardCount} = getScreenActionCounts();
  const existing = [...renderedRects];
  const entries = [];
  if (!touchpadCount) {
    const first = buildActionEntry('MouseMove', bounds, existing);
    entries.push(first.entry);
    existing.push(first.rect);
  }
  if (!keyboardCount) {
    const second = buildActionEntry('VirtualKeyboard', bounds, existing);
    entries.push(second.entry);
  }
  if (!entries.length) {
    const first = buildActionEntry('MouseMove', bounds, existing);
    entries.push(first.entry);
    existing.push(first.rect);
    const second = buildActionEntry('VirtualKeyboard', bounds, existing);
    entries.push(second.entry);
  }
  placeNewEntriesOnCanvas(entries, '「鼠标移动」与「键盘」已放到画面上，可分别拖放与调节');
});

clearChordBtn.addEventListener('click', () => {
  draftKeys = [];
  if (!userTouchedName) keyNameInput.value = '';
  renderDraftChordUI();
});

mouseTileBtns.forEach(btn => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.mouseId;
    if (!MOUSE_KEY_IDS.has(id)) return;
    draftMouseId = id;
    if (!userTouchedMouseName) {
      mouseNameInput.value = MOUSE_LABELS[id];
    }
    syncMouseTilesUI();
    showKeyFormError('');
  });
});

// 将一个或多个新建按键直接放入 2D 画布并切入布局态
function placeNewEntriesOnCanvas(entries, toastText) {
  if (layout.length + entries.length > MAX_KEYS_COUNT) {
    showKeyFormError(`最多可放置 ${MAX_KEYS_COUNT} 个按键`);
    return false;
  }

  const next = cloneLayout(layout);
  const startIdx = next.length;
  for (const entry of entries) next.push(entry);

  try {
    persistLayout(next, {throwOnError: true, rerender: false});
  } catch (error) {
    showKeyFormError(error?.message || '放置按键失败');
    return false;
  }

  keyDialog.close('save');

  if (keysHidden) setKeysHidden(false);
  isEditing = true;
  selectedIndex = startIdx;
  renderOverlay();

  const addedIndices = entries.map((_, i) => startIdx + i);
  triggerBeacon(addedIndices);
  showToast(toastText || '已放到画面上，拖动即可摆放位置');
  announce(toastText || '新按键已放到画面上，可拖动调整位置');
  return true;
}

// 一键放置十字方向键组（4 个独立可拖放、调大小与透明度的方向键）
addDpadPackBtn.addEventListener('click', () => {
  const arrowIds = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
  if (!arrowIds.every(id => keyLabelById.has(id))) {
    showKeyFormError('当前配置不支持方向键');
    return;
  }

  const bounds = getOverlayBounds();
  const sz = DEFAULT_ARROW_SIZE;
  const sampleItem = {label: '↑', keys: ['ArrowUp'], size: sz};
  const box = computeKeyBox(sampleItem, bounds);
  const stepX = box.width + 8;
  const stepY = box.height + 8;

  const cx = Math.round(clamp(bounds.width * 0.22, box.width + 14, Math.max(box.width + 14, bounds.width - box.width * 2 - 14)));
  const cy = Math.round(clamp(bounds.height * 0.44, box.height + 68, Math.max(box.height + 68, bounds.height - box.height * 2 - 24)));

  const defs = [
    {label: '↑', key: 'ArrowUp', x: cx, y: cy - stepY},
    {label: '←', key: 'ArrowLeft', x: cx - stepX, y: cy},
    {label: '↓', key: 'ArrowDown', x: cx, y: cy + stepY},
    {label: '→', key: 'ArrowRight', x: cx + stepX, y: cy},
  ];

  const entries = defs.map(d => ({
    label: d.label,
    keys: [d.key],
    size: sz,
    opacity: DEFAULT_KEY_OPACITY,
    position: normalizePlacement({x: d.x, y: d.y, width: box.width, height: box.height}, bounds),
  }));

  placeNewEntriesOnCanvas(entries, '十字方向键组已放到画面，每个方向键可单独调节');
});

// 点击单个方向键卡片直接放置（或编辑时替换当前绑定）
dirSingleGridEl.addEventListener('click', event => {
  const tile = event.target instanceof Element ? event.target.closest('[data-dir-key]') : null;
  if (!tile) return;
  const dirKey = tile.dataset.dirKey;
  const dirLabel = tile.dataset.dirLabel;
  if (!dirKey || !keyLabelById.has(dirKey)) return;

  const isEdit = editingKeyIndex >= 0 && editingKeyIndex < layout.length;
  if (isEdit) {
    const next = cloneLayout(layout);
    const existing = next[editingKeyIndex];
    next[editingKeyIndex] = {
      ...existing,
      label: dirLabel,
      keys: [dirKey],
    };
    try {
      persistLayout(next, {throwOnError: true});
    } catch (error) {
      showKeyFormError(error?.message || '修改按键失败');
      return;
    }
    keyDialog.close('save');
    showToast(`已更新为“${dirLabel}”`);
    return;
  }

  const bounds = getOverlayBounds();
  const draft = {label: dirLabel, keys: [dirKey], size: DEFAULT_ARROW_SIZE, opacity: DEFAULT_KEY_OPACITY};
  const box = computeKeyBox(draft, bounds);
  const spawn = findOpenSpawnRect(box, renderedRects, bounds);
  draft.position = normalizePlacement(spawn, bounds);
  placeNewEntriesOnCanvas([draft], `方向键“${dirLabel}”已放到画面上`);
});

// 一键放置鼠标左右双键
addMousePairBtn.addEventListener('click', () => {
  if (!hasMouseChoices) {
    showKeyFormError('当前版本未提供鼠标键接口');
    return;
  }

  const bounds = getOverlayBounds();
  const sz = DEFAULT_MOUSE_SIZE;
  const box = computeKeyBox({label: '左键', keys: ['MouseLeft'], size: sz}, bounds);
  const gap = 10;
  const totalW = box.width * 2 + gap;
  const startX = Math.round(clamp(bounds.width * 0.78 - totalW / 2, 10, Math.max(10, bounds.width - totalW - 12)));
  const startY = Math.round(clamp(bounds.height * 0.44 - box.height / 2, 68, Math.max(68, bounds.height - box.height - 60)));

  const entries = [
    {
      label: '左键',
      keys: ['MouseLeft'],
      size: sz,
      opacity: DEFAULT_KEY_OPACITY,
      position: normalizePlacement({x: startX, y: startY, width: box.width, height: box.height}, bounds),
    },
    {
      label: '右键',
      keys: ['MouseRight'],
      size: sz,
      opacity: DEFAULT_KEY_OPACITY,
      position: normalizePlacement({x: startX + box.width + gap, y: startY, width: box.width, height: box.height}, bounds),
    },
  ];

  placeNewEntriesOnCanvas(entries, '鼠标左/右键已放到画面，拖动即可分别摆放');
});

// 提交单键 / 组合键 / 单个鼠标键
keyForm.addEventListener('submit', event => {
  event.preventDefault();
  showKeyFormError('');

  const isEdit = editingKeyIndex >= 0 && editingKeyIndex < layout.length;
  let label = '';
  let keys = [];

  if (dialogTab === 'action') {
    if (!hasScreenActionChoices || !SCREEN_ACTION_IDS.has(draftActionId)) {
      showKeyFormError('请选择要放到画面上的动作');
      return;
    }
    label = actionNameInput.value.trim() || keyLabelById.get(draftActionId);
    if (label.length > MAX_LABEL_LENGTH) {
      showKeyFormError(`动作名称不能超过 ${MAX_LABEL_LENGTH} 个字符`);
      actionNameInput.focus();
      return;
    }
    keys = [draftActionId];
  } else if (dialogTab === 'mouse') {
    if (!hasMouseChoices || !MOUSE_KEY_IDS.has(draftMouseId)) {
      showKeyFormError('请选择左键、右键或滚轮');
      return;
    }
    label = mouseNameInput.value.trim() || MOUSE_LABELS[draftMouseId];
    if (label.length > MAX_LABEL_LENGTH) {
      showKeyFormError(`按键名称不能超过 ${MAX_LABEL_LENGTH} 个字符`);
      mouseNameInput.focus();
      return;
    }
    keys = [draftMouseId];
  } else {
    if (draftKeys.length < 1 || draftKeys.length > MAX_CHORD_LENGTH) {
      showKeyFormError(`请点选 1～${MAX_CHORD_LENGTH} 个按键`);
      return;
    }
    if (new Set(draftKeys).size !== draftKeys.length || !draftKeys.every(id => keyLabelById.has(id))) {
      showKeyFormError('所选组合键包含重复或无效按键');
      return;
    }
    label = keyNameInput.value.trim() || suggestNameFromKeys(draftKeys);
    if (!label || label.length > MAX_LABEL_LENGTH) {
      showKeyFormError(`按键名称应为 1～${MAX_LABEL_LENGTH} 个字符`);
      keyNameInput.focus();
      return;
    }
    keys = [...draftKeys];
  }

  if (isEdit) {
    // 修改时严格保留既有 position / size / opacity
    const next = cloneLayout(layout);
    const prev = next[editingKeyIndex];
    next[editingKeyIndex] = {
      ...prev,
      label,
      keys,
    };

    try {
      persistLayout(next, {throwOnError: true});
    } catch (error) {
      showKeyFormError(error?.message || '保存按键失败');
      return;
    }

    keyDialog.close('save');
    if (selectedIndex === editingKeyIndex) syncInspectorFields();
    if (keysListDialog.open) renderKeysInventory();
    showToast(`已更新“${label}”`);
    announce(`已更新“${label}”`);
    return;
  }

  // 新建按键直接进入画面上的二维放置
  const bounds = getOverlayBounds();
  const baseEntry = {label, keys};
  const initSize = getDefaultSizeForItem(baseEntry);
  const entry = {
    label,
    keys,
    size: initSize,
    opacity: DEFAULT_KEY_OPACITY,
  };
  const box = computeKeyBox(entry, bounds);
  const spawn = findOpenSpawnRect(box, renderedRects, bounds);
  entry.position = normalizePlacement(spawn, bounds);

  placeNewEntriesOnCanvas([entry], `“${label}”已放到画面上，拖动即可摆放`);
});

keyCancelBtn.addEventListener('click', () => keyDialog.close('cancel'));
keyCloseXBtn.addEventListener('click', () => keyDialog.close('cancel'));

keyDialog.addEventListener('close', () => {
  const saved = keyDialog.returnValue === 'save';
  const target = keyDialogReturnFocus;
  keyDialogReturnFocus = null;
  showKeyFormError('');
  if (!saved) {
    restoreFocus(target, isEditing ? quickAddBtn : editModeBtn);
  }
});

// ---------------------------------------------------------------------------
// 全部按键清单（发现并定位 0% 全透明键、重排叠放顺序、改键/复制/删除）
// ---------------------------------------------------------------------------

function renderKeysInventory() {
  const invisibleCount = layout.filter(item => getEffectiveOpacity(item) < LOW_OPACITY_THRESHOLD).length;
  keysListSubEl.textContent = invisibleCount > 0
    ? `共 ${layout.length} 个按键（含 ${invisibleCount} 个低不透明度/不可见键）· 点“定位”立即高亮选中`
    : `共 ${layout.length} 个按键 · 可调整叠放顺序或快速定位`;

  if (layout.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'inventory-empty';
    empty.textContent = '画面上暂无按键，点下方“添加按键”即可自由摆放。';
    keysInventoryListEl.replaceChildren(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  layout.forEach((item, index) => {
    const opacity = getEffectiveOpacity(item);
    const pct = Math.round(opacity * 100);
    const size = getEffectiveSize(item);
    const isLow = opacity < LOW_OPACITY_THRESHOLD;

    const li = document.createElement('li');
    li.className = 'inventory-row' + (isLow ? ' is-invisible' : '');

    const top = document.createElement('div');
    top.className = 'inventory-top';

    const meta = document.createElement('div');
    meta.className = 'inventory-meta';

    const titleLine = document.createElement('div');
    titleLine.className = 'inventory-title-line';

    const nameEl = document.createElement('span');
    nameEl.className = 'inventory-name';
    nameEl.textContent = item.label;
    titleLine.append(nameEl);

    if (isLow) {
      const ghost = document.createElement('span');
      ghost.className = 'inventory-ghost-badge';
      ghost.textContent = pct === 0 ? '0% 不可见' : `不透明 ${pct}%`;
      titleLine.append(ghost);
    }

    const sub = document.createElement('span');
    sub.className = 'inventory-sub';
    sub.textContent = `${formatItemBindingLabel(item.keys)} · ${size}px · 不透明度 ${pct}%`;

    meta.append(titleLine, sub);
    top.append(meta);

    const actions = document.createElement('div');
    actions.className = 'inventory-actions';

    const locateBtn = document.createElement('button');
    locateBtn.type = 'button';
    locateBtn.className = 'insp-action-btn';
    locateBtn.textContent = '定位';
    locateBtn.addEventListener('click', () => {
      keysListDialog.close('locate');
      if (!isEditing) setEditingMode(true);
      selectKey(index);
      triggerBeacon([index]);
      showToast(`已选中“${item.label}”`);
    });

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'insp-action-btn';
    upBtn.textContent = '上移';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => reorderKeyItem(index, index - 1));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'insp-action-btn';
    downBtn.textContent = '下移';
    downBtn.disabled = index === layout.length - 1;
    downBtn.addEventListener('click', () => reorderKeyItem(index, index + 1));

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'insp-action-btn';
    editBtn.textContent = '改键';
    editBtn.addEventListener('click', () => {
      keysListDialog.close('edit');
      openKeyDialog(index, keysListBtn);
    });

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'insp-action-btn';
    dupBtn.textContent = '复制';
    dupBtn.disabled = layout.length >= MAX_KEYS_COUNT;
    dupBtn.addEventListener('click', () => {
      keysListDialog.close('dup');
      duplicateKeyItem(index);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'insp-action-btn is-danger';
    delBtn.textContent = '删除';
    delBtn.addEventListener('click', () => deleteKeyItem(index));

    actions.append(locateBtn, upBtn, downBtn, editBtn, dupBtn, delBtn);
    li.append(top, actions);
    fragment.append(li);
  });

  keysInventoryListEl.replaceChildren(fragment);
  listAddBtn.disabled = layout.length >= MAX_KEYS_COUNT;
}

function openKeysListDialog(triggerEl) {
  flushInspectorIfDirty();
  keysListReturnFocus =
    triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  renderKeysInventory();
  keysListDialog.showModal();
}

listCloseXBtn.addEventListener('click', () => keysListDialog.close('close'));
listAddBtn.addEventListener('click', () => {
  keysListDialog.close('add');
  openKeyDialog(-1, quickAddBtn);
});
listResetBtn.addEventListener('click', () => {
  keysListDialog.close('reset');
  openResetDialog(keysListBtn);
});
keysListDialog.addEventListener('close', () => {
  const reason = keysListDialog.returnValue;
  const target = keysListReturnFocus;
  keysListReturnFocus = null;
  if (reason === 'close' || reason === '') {
    restoreFocus(target, keysListBtn);
  }
});

// ---------------------------------------------------------------------------
// 恢复默认确认弹窗
// ---------------------------------------------------------------------------

function openResetDialog(triggerEl) {
  flushInspectorIfDirty();
  resetReturnFocus =
    triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  resetDialog.showModal();
  resetCancelBtn.focus();
}

resetForm.addEventListener('submit', event => {
  event.preventDefault();
  try { schemes.keepPrevious(); } catch {
    resetDialog.close('cancel');
    showToast('未能备份当前布局，已取消恢复默认', true);
    return;
  }
  const defaultsCopy = cloneLayout(ctl.defaults);
  selectedIndex = -1;
  if (persistLayout(defaultsCopy)) {
    showToast('已恢复默认按键布局');
    announce('已恢复默认按键布局');
  }
  resetDialog.close('confirm');
});

resetCancelBtn.addEventListener('click', () => resetDialog.close('cancel'));
resetDialog.addEventListener('close', () => {
  const target = resetReturnFocus;
  resetReturnFocus = null;
  restoreFocus(target, isEditing ? editDoneBtn : editModeBtn);
});

// ---------------------------------------------------------------------------
// 启动初始化
// ---------------------------------------------------------------------------

renderPresetsStrip();
syncOrientationUI(ctl.getOrientation());
dockPosition = readDockPlacement();
layout = cloneLayout(ctl.readLayout());
notifyLayoutPresence();
renderConnectionState();
renderOverlay();

function formDisplay(){
  if(!slot())return;
  appEl.dataset.form=slot();
  if(!isEditing)setKeysHidden(flag('FoldDesk.hideKeys'));
  layoutsBtn.title=slotLabel()+' · 布局方案';
  layoutsBtn.setAttribute('aria-label',layoutsBtn.title);
}
formDisplay();
window.addEventListener('folddesk:form-leave',()=>{
  cancelKeyPresses();
  releaseJoystick();
  cancelActiveGesture();
  cancelDockDrag();
  if(isBatchAdjusting())restoreBatchSnapshotInternal();
  else flushInspectorIfDirty();
  if(isEditing) {
    for(const d of document.querySelectorAll('dialog[open]'))d.close('cancel');
    setEditingMode(false);
  }
});
window.addEventListener('folddesk:form',e=>{
  inspectorDirty=false; selectedIndex=-1;
  dockPosition=readDockPlacement();
  layout=cloneLayout(ctl.readLayout());
  formDisplay();
  notifyLayoutPresence();
  renderOverlay();
  projectDockPosition();
  scheduleReproject();
  window.dispatchEvent(new Event('folddesk:layout-restored'));
  appEl.classList.add('fd-reflow');
  setTimeout(()=>appEl.classList.remove('fd-reflow'),230);
  if(e.detail.reload)showToast(slotLabel()+'布局已更新');
  announce('使用'+slotLabel()+'布局');
});
window.addEventListener('folddesk:storage-failed',()=>showToast('手机空间不足，部分偏好未保存',true));
