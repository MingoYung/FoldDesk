"""Input for the local, unlocked Windows session. Called only by DirectSession."""
import ctypes
import desktop_access
import math
import struct
from ctypes import wintypes


VKEY = {
    "ControlLeft": 0xA2, "ShiftLeft": 0xA0, "AltLeft": 0xA4, "MetaLeft": 0x5B,
    "Escape": 0x1B, "Tab": 0x09, "Enter": 0x0D, "Space": 0x20, "Backspace": 0x08,
    "Delete": 0x2E, "ArrowUp": 0x26, "ArrowLeft": 0x25, "ArrowDown": 0x28,
    "ArrowRight": 0x27, "Home": 0x24, "End": 0x23, "PageUp": 0x21,
    "PageDown": 0x22, "Insert": 0x2D, "PrintScreen": 0x2C, "CapsLock": 0x14,
    "Minus": 0xBD, "Equal": 0xBB, "BracketLeft": 0xDB, "BracketRight": 0xDD,
    "Backslash": 0xDC, "Semicolon": 0xBA, "Quote": 0xDE, "Comma": 0xBC,
    "Period": 0xBE, "Slash": 0xBF, "Backquote": 0xC0,
}
VKEY.update({"Key" + ch: ord(ch) for ch in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"})
VKEY.update({"Digit" + ch: ord(ch) for ch in "0123456789"})
VKEY.update({f"F{n}": 0x6F + n for n in range(1, 13)})
EXTENDED = {"MetaLeft", "Delete", "ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight",
            "Home", "End", "PageUp", "PageDown", "Insert", "PrintScreen"}
BUTTONS = {"left": (0x0002, 0x0004), "right": (0x0008, 0x0010), "middle": (0x0020, 0x0040)}
MAX_POINTER_DELTA = 512


class _Mouse(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("data", wintypes.DWORD),
                ("flags", wintypes.DWORD), ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class _Key(ctypes.Structure):
    _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD), ("flags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]


class _Payload(ctypes.Union):
    _fields_ = [("mouse", _Mouse), ("key", _Key)]


class _Input(ctypes.Structure):
    _fields_ = [("kind", wintypes.DWORD), ("payload", _Payload)]


class WindowsInput:
    def __init__(self):
        user32 = ctypes.WinDLL("user32", use_last_error=True)
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
        self._send = user32.SendInput
        self._send.argtypes = (wintypes.UINT, ctypes.POINTER(_Input), ctypes.c_int)
        self._send.restype = wintypes.UINT
        self._map_vk = user32.MapVirtualKeyW
        self._map_vk.argtypes = (wintypes.UINT, wintypes.UINT)
        self._map_vk.restype = wintypes.UINT
        self._get_fg_window = user32.GetForegroundWindow
        self._get_fg_window.restype = wintypes.HWND
        self._get_win_pid = user32.GetWindowThreadProcessId
        self._get_win_pid.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
        self._get_win_pid.restype = wintypes.DWORD
        self._get_current_process = kernel32.GetCurrentProcess
        self._get_current_process.restype = wintypes.HANDLE
        self._open_process = kernel32.OpenProcess
        self._open_process.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
        self._open_process.restype = wintypes.HANDLE
        self._close_handle = kernel32.CloseHandle
        self._close_handle.argtypes = (wintypes.HANDLE,)
        self._close_handle.restype = wintypes.BOOL
        self._open_token = advapi32.OpenProcessToken
        self._open_token.argtypes = (wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE))
        self._open_token.restype = wintypes.BOOL
        self._get_token_info = advapi32.GetTokenInformation
        self._get_token_info.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD))
        self._get_token_info.restype = wintypes.BOOL
        self._sid_subcount = advapi32.GetSidSubAuthorityCount
        self._sid_subcount.argtypes = (ctypes.c_void_p,)
        self._sid_subcount.restype = ctypes.POINTER(ctypes.c_ubyte)
        self._sid_sub = advapi32.GetSidSubAuthority
        self._sid_sub.argtypes = (ctypes.c_void_p, wintypes.DWORD)
        self._sid_sub.restype = ctypes.POINTER(wintypes.DWORD)
        rid, _ = self._query_handle_integrity(self._get_current_process())
        self._self_integrity = rid if rid is not None else 0x2000

    def _query_handle_integrity(self, proc_handle):
        tok = wintypes.HANDLE()
        if not self._open_token(proc_handle, 0x0008, ctypes.byref(tok)):
            return None, ctypes.get_last_error() == 5
        try:
            size = wintypes.DWORD(0)
            self._get_token_info(tok, 25, None, 0, ctypes.byref(size))
            if not size.value:
                return None, False
            buf = (ctypes.c_ubyte * size.value)()
            if not self._get_token_info(tok, 25, buf, size.value, ctypes.byref(size)):
                return None, False
            sid = ctypes.cast(buf, ctypes.POINTER(ctypes.c_void_p)).contents
            cnt = self._sid_subcount(sid).contents.value
            return int(self._sid_sub(sid, cnt - 1).contents.value), False
        finally:
            self._close_handle(tok)

    def _query_pid_integrity(self, pid):
        proc = self._open_process(0x1000, False, pid)
        if not proc:
            return None, ctypes.get_last_error() == 5
        try:
            return self._query_handle_integrity(proc)
        finally:
            self._close_handle(proc)

    def _guard_input_target(self):
        # 1. Hard-block lock screen / Winlogon / UAC secure desktops even when matching a High shell.
        if not desktop_access.unlocked():
            raise PermissionError("当前处于锁屏或系统安全桌面，已拒绝远程输入。")
        # 2. Catch UIPI integrity mismatches loudly: Windows SendInput otherwise returns 1 silently!
        fg = self._get_fg_window()
        if fg:
            pid = wintypes.DWORD(0)
            self._get_win_pid(fg, ctypes.byref(pid))
            if pid.value:
                fg_rid, denied = self._query_pid_integrity(pid.value)
                if denied or (fg_rid is not None and fg_rid > self._self_integrity):
                    raise PermissionError("当前焦点窗口权限高于 Fold Desk（如管理员窗口或 UAC），Windows 已拦截远程输入。")

    def _scan(self, vk):
        return int(self._map_vk(vk, 0)) & 0xFF

    def _insert(self, kind, payload):
        self._guard_input_target()
        item = _Input(kind, payload)
        ctypes.set_last_error(0)
        if self._send(1, ctypes.byref(item), ctypes.sizeof(item)) != 1:
            err = ctypes.get_last_error()
            if err == 5:
                raise PermissionError("Windows 拒绝了输入（当前焦点可能是管理员高权限窗口、UAC 或锁屏）。")
            raise OSError(f"Windows 未接受输入（错误码 {err}），请检查是否处于锁屏、UAC 或高权限窗口。")

    def key(self, code, down):
        vk = VKEY[code]
        scan = self._scan(vk)
        flags = (1 if code in EXTENDED else 0) | (0 if down else 2)
        self._insert(1, _Payload(key=_Key(vk, scan, flags)))

    def text(self, text):
        self._guard_input_target()
        utf16 = text.encode('utf-16-le')
        # VK_PACKET preserves the UTF-16 units. A newline uses the real Enter
        # key so Windows edit controls handle multiline input as usual.
        units = [u for (u,) in struct.iter_unpack('<H', utf16)]
        enter_scan = self._scan(VKEY['Enter'])
        items = []
        i = 0
        while i < len(units):
            unit = units[i]
            if unit == 10:
                items.extend(_Input(1, _Payload(key=_Key(VKEY['Enter'], enter_scan, up))) for up in (0, 2))
                i += 1
            elif 0xD800 <= unit <= 0xDBFF and i + 1 < len(units) and 0xDC00 <= units[i + 1] <= 0xDFFF:
                low = units[i + 1]
                # Keep surrogate pair down/up nested for TSF/UWP compatibility.
                items.append(_Input(1, _Payload(key=_Key(0, unit, 4))))
                items.append(_Input(1, _Payload(key=_Key(0, low, 4))))
                items.append(_Input(1, _Payload(key=_Key(0, unit, 6))))
                items.append(_Input(1, _Payload(key=_Key(0, low, 6))))
                i += 2
            else:
                items.extend(_Input(1, _Payload(key=_Key(0, unit, 4 | up))) for up in (0, 2))
                i += 1
        batch = (_Input * len(items))(*items)
        ctypes.set_last_error(0)
        sent = self._send(len(batch), batch, ctypes.sizeof(_Input))
        if sent != len(batch):
            err = ctypes.get_last_error()
            if sent % 2:
                self._send(1, ctypes.byref(items[sent]), ctypes.sizeof(_Input))
            if err == 5:
                raise PermissionError("Windows 拒绝了文字输入（当前焦点可能是管理员高权限窗口、UAC 或锁屏）。")
            raise OSError(f'Windows 未接受全部文字输入（错误码 {err}）。')

    def button(self, button, down):
        self._insert(0, _Payload(mouse=_Mouse(0, 0, 0, BUTTONS[button][0 if down else 1])))

    def pointer(self, x, y):
        # MOUSEEVENTF_ABSOLUTE without VIRTUALDESK maps to the captured primary display.
        self._insert(0, _Payload(mouse=_Mouse(round(65535*x), round(65535*y), 0, 0x8001)))

    def pointer_delta(self, dx, dy):
        # MOUSEEVENTF_MOVE without ABSOLUTE moves relative to the current real Windows cursor
        # and never presses or releases any mouse buttons.
        self._insert(0, _Payload(mouse=_Mouse(dx, dy, 0, 0x0001)))

    def wheel(self, steps):
        self._insert(0, _Payload(mouse=_Mouse(0, 0, steps * 120, 0x0800)))


class InputState:
    def __init__(self, device):
        self.device = device
        self.held = {}

    def _change(self, kind, code, down):
        mapping = VKEY if kind == "key" else BUTTONS
        if not isinstance(code, str) or code not in mapping or type(down) is not bool:
            raise ValueError("不支持的键位或按键状态。")
        token = (kind, code)
        if down == (token in self.held):
            return
        getattr(self.device, kind)(code, down)
        if down:
            self.held[token] = None
        else:
            del self.held[token]

    def release(self):
        for kind, code in reversed(tuple(self.held)):
            try:
                self._change(kind, code, False)
            except OSError:
                # An unavailable Windows desktop can reject releases; try all remaining inputs.
                continue

    def handle(self, message):
        kind = message.get("type")
        if kind in ("key", "button"):
            self._change(kind, message.get("code" if kind == "key" else "button"), message.get("down"))
        elif kind == "keys":
            keys = message.get("keys")
            if (not isinstance(keys, list) or not 1 <= len(keys) <= 4
                    or any(not isinstance(k, str) or k not in VKEY for k in keys)
                    or len(set(keys)) != len(keys)):
                raise ValueError("组合键须包含 1 至 4 个支持的键位。")
            new_keys = [code for code in keys if ("key", code) not in self.held]
            try:
                for code in new_keys:
                    self._change("key", code, True)
            finally:
                for code in reversed(new_keys):
                    self._change("key", code, False)
        elif kind == "pointer":
            coords = (message.get("x"), message.get("y"))
            if any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 1 for v in coords):
                raise ValueError("坐标必须在画面内。")
            self.device.pointer(*coords)
        elif kind == "pointerDelta":
            dx, dy = message.get("dx"), message.get("dy")
            if (type(dx) is not int or type(dy) is not int
                    or not -MAX_POINTER_DELTA <= dx <= MAX_POINTER_DELTA
                    or not -MAX_POINTER_DELTA <= dy <= MAX_POINTER_DELTA):
                raise ValueError("相对移动步长无效。")
            if dx or dy:
                self.device.pointer_delta(dx, dy)
        elif kind == 'text':
            text = message.get('text')
            if (not isinstance(text, str) or not 1 <= len(text) <= 64 or
                    any((ord(c) < 32 and c != '\n') or 127 <= ord(c) <= 159 or
                        0xD800 <= ord(c) <= 0xDFFF for c in text)):
                raise ValueError('每次可发送 1 至 64 个字符或换行。')
            self.device.text(text)
        elif kind == "wheel":
            delta = message.get("delta")
            if type(delta) is not int or not -8 <= delta <= 8:
                raise ValueError("滚轮幅度无效。")
            self.device.wheel(delta)
        elif kind == "release":
            self.release()
        else:
            raise ValueError("不支持的控制消息。")
