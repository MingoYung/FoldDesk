"""Current-Windows-user-only local Named Pipe IPC server for Harness notifications.

Security properties:
- Strictly local Named Pipe (PIPE_REJECT_REMOTE_CLIENTS): no TCP/UDP ports, no HTTP.
- Protected DACL (D:P(A;;GRGW;;;<CURRENT_USER_SID>)): only the current Windows user SID
  may open the pipe; Everyone/Users/Guests/Network/other local accounts are denied.
- Anti-squatting: the initial pipe instance requires FILE_FLAG_FIRST_PIPE_INSTANCE.
- Per-connection identity check: calls ImpersonateNamedPipeClient + OpenThreadToken +
  EqualSid(client_sid, server_sid) + RevertToSelf before reading any payload.
- Bounded frame size (8 KiB) and bounded concurrent handlers (16 workers) with
  overlapped I/O so stop() exits immediately without hanging.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import threading
import time

PIPE_ACCESS_DUPLEX = 0x00000003
FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000
FILE_FLAG_OVERLAPPED = 0x40000000

PIPE_TYPE_BYTE = 0x00000000
PIPE_READMODE_BYTE = 0x00000000
PIPE_WAIT = 0x00000000
PIPE_REJECT_REMOTE_CLIENTS = 0x00000008

INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
ERROR_IO_PENDING = 997
ERROR_PIPE_CONNECTED = 535
ERROR_BROKEN_PIPE = 109
ERROR_MORE_DATA = 234
WAIT_OBJECT_0 = 0
WAIT_TIMEOUT = 0x00000102
INFINITE = 0xFFFFFFFF

TOKEN_QUERY = 0x0008
TOKEN_USER = 1
SDDL_REVISION_1 = 1

MAX_REQUEST_BYTES = 8192
MAX_PIPE_INSTANCES = 16
IO_TIMEOUT_MS = 5000

kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
advapi32 = ctypes.WinDLL('advapi32', use_last_error=True)


class SECURITY_ATTRIBUTES(ctypes.Structure):
    _fields_ = [
        ('nLength', wintypes.DWORD),
        ('lpSecurityDescriptor', wintypes.LPVOID),
        ('bInheritHandle', wintypes.BOOL),
    ]


class OVERLAPPED(ctypes.Structure):
    _fields_ = [
        ('Internal', ctypes.c_size_t),
        ('InternalHigh', ctypes.c_size_t),
        ('Offset', wintypes.DWORD),
        ('OffsetHigh', wintypes.DWORD),
        ('hEvent', wintypes.HANDLE),
    ]


class SID_AND_ATTRIBUTES(ctypes.Structure):
    _fields_ = [
        ('Sid', wintypes.LPVOID),
        ('Attributes', wintypes.DWORD),
    ]


def _bind(dll, name, restype, *argtypes):
    fn = getattr(dll, name)
    fn.restype = restype
    fn.argtypes = argtypes
    return fn


_GetCurrentProcess = _bind(kernel32, 'GetCurrentProcess', wintypes.HANDLE)
_GetCurrentThread = _bind(kernel32, 'GetCurrentThread', wintypes.HANDLE)
_CloseHandle = _bind(kernel32, 'CloseHandle', wintypes.BOOL, wintypes.HANDLE)
_LocalFree = _bind(kernel32, 'LocalFree', wintypes.HLOCAL, wintypes.HLOCAL)
_CreateEventW = _bind(kernel32, 'CreateEventW', wintypes.HANDLE,
                      wintypes.LPVOID, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR)
_SetEvent = _bind(kernel32, 'SetEvent', wintypes.BOOL, wintypes.HANDLE)
_ResetEvent = _bind(kernel32, 'ResetEvent', wintypes.BOOL, wintypes.HANDLE)
_WaitForMultipleObjects = _bind(kernel32, 'WaitForMultipleObjects', wintypes.DWORD,
                                wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE),
                                wintypes.BOOL, wintypes.DWORD)
_CancelIoEx = _bind(kernel32, 'CancelIoEx', wintypes.BOOL,
                    wintypes.HANDLE, ctypes.POINTER(OVERLAPPED))
_GetOverlappedResult = _bind(kernel32, 'GetOverlappedResult', wintypes.BOOL,
                             wintypes.HANDLE, ctypes.POINTER(OVERLAPPED),
                             ctypes.POINTER(wintypes.DWORD), wintypes.BOOL)
_CreateNamedPipeW = _bind(kernel32, 'CreateNamedPipeW', wintypes.HANDLE,
                          wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                          wintypes.DWORD, wintypes.DWORD, wintypes.DWORD,
                          wintypes.DWORD, ctypes.POINTER(SECURITY_ATTRIBUTES))
_ConnectNamedPipe = _bind(kernel32, 'ConnectNamedPipe', wintypes.BOOL,
                          wintypes.HANDLE, ctypes.POINTER(OVERLAPPED))
_DisconnectNamedPipe = _bind(kernel32, 'DisconnectNamedPipe', wintypes.BOOL, wintypes.HANDLE)
_FlushFileBuffers = _bind(kernel32, 'FlushFileBuffers', wintypes.BOOL, wintypes.HANDLE)
_ReadFile = _bind(kernel32, 'ReadFile', wintypes.BOOL,
                  wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                  ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(OVERLAPPED))
_WriteFile = _bind(kernel32, 'WriteFile', wintypes.BOOL,
                   wintypes.HANDLE, wintypes.LPCVOID, wintypes.DWORD,
                   ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(OVERLAPPED))

_OpenProcessToken = _bind(advapi32, 'OpenProcessToken', wintypes.BOOL,
                          wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE))
_OpenThreadToken = _bind(advapi32, 'OpenThreadToken', wintypes.BOOL,
                         wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL,
                         ctypes.POINTER(wintypes.HANDLE))
_GetTokenInformation = _bind(advapi32, 'GetTokenInformation', wintypes.BOOL,
                             wintypes.HANDLE, wintypes.DWORD, wintypes.LPVOID,
                             wintypes.DWORD, ctypes.POINTER(wintypes.DWORD))
_ConvertSidToStringSidW = _bind(advapi32, 'ConvertSidToStringSidW', wintypes.BOOL,
                                wintypes.LPVOID, ctypes.POINTER(wintypes.LPWSTR))
_ConvertStringSecurityDescriptorToSecurityDescriptorW = _bind(
    advapi32, 'ConvertStringSecurityDescriptorToSecurityDescriptorW', wintypes.BOOL,
    wintypes.LPCWSTR, wintypes.DWORD, ctypes.POINTER(wintypes.LPVOID),
    ctypes.POINTER(wintypes.DWORD))
_ImpersonateNamedPipeClient = _bind(advapi32, 'ImpersonateNamedPipeClient',
                                    wintypes.BOOL, wintypes.HANDLE)
_RevertToSelf = _bind(advapi32, 'RevertToSelf', wintypes.BOOL)
_EqualSid = _bind(advapi32, 'EqualSid', wintypes.BOOL, wintypes.LPVOID, wintypes.LPVOID)


def _token_user_buffer(token_handle):
    needed = wintypes.DWORD(0)
    _GetTokenInformation(token_handle, TOKEN_USER, None, 0, ctypes.byref(needed))
    if not needed.value:
        raise ctypes.WinError(ctypes.get_last_error())
    buf = ctypes.create_string_buffer(needed.value)
    if not _GetTokenInformation(token_handle, TOKEN_USER, buf, needed.value, ctypes.byref(needed)):
        raise ctypes.WinError(ctypes.get_last_error())
    return buf


def current_user_sid():
    """Return (sid_string, backing_buffer, sid_pointer) for the current Windows user."""
    token = wintypes.HANDLE()
    if not _OpenProcessToken(_GetCurrentProcess(), TOKEN_QUERY, ctypes.byref(token)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        buf = _token_user_buffer(token)
        sid_ptr = SID_AND_ATTRIBUTES.from_buffer(buf).Sid
        str_ptr = wintypes.LPWSTR()
        if not _ConvertSidToStringSidW(sid_ptr, ctypes.byref(str_ptr)):
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            sid_text = str_ptr.value
        finally:
            _LocalFree(str_ptr)
        return sid_text, buf, sid_ptr
    finally:
        _CloseHandle(token)


def default_state_dir():
    return Path(os.environ['LOCALAPPDATA']) / 'FoldDesk' / 'Direct'


def _normalized_dir_key(folder):
    resolved = os.path.normcase(os.path.normpath(os.path.abspath(str(folder))))
    return resolved.rstrip('\\/')


def pipe_name_for_state_dir(state_dir=None):
    """Deterministic per-user pipe name; custom state_dir gets an isolated hash suffix."""
    sid_text, _, _ = current_user_sid()
    base = f'FoldDesk.HarnessNotice.{sid_text}'
    target = default_state_dir() if state_dir is None else Path(state_dir)
    if _normalized_dir_key(target) == _normalized_dir_key(default_state_dir()):
        return rf'\\.\pipe\{base}'
    digest = hashlib.sha256(_normalized_dir_key(target).encode('utf-8')).hexdigest()[:16]
    return rf'\\.\pipe\{base}.{digest}'


def _build_user_only_sd(sid_text):
    # Protected DACL granting Generic Read + Generic Write ONLY to the current user SID.
    sddl = f'D:P(A;;GRGW;;;{sid_text})'
    sd = wintypes.LPVOID()
    if not _ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl, SDDL_REVISION_1, ctypes.byref(sd), None):
        raise ctypes.WinError(ctypes.get_last_error())
    return sd


def _verify_client_same_user(pipe_handle, expected_sid_ptr):
    """Impersonate client at Identification level and assert client SID == server SID."""
    if not _ImpersonateNamedPipeClient(pipe_handle):
        return False
    token = wintypes.HANDLE()
    try:
        if not _OpenThreadToken(_GetCurrentThread(), TOKEN_QUERY, True, ctypes.byref(token)):
            return False
        buf = _token_user_buffer(token)
        client_sid_ptr = SID_AND_ATTRIBUTES.from_buffer(buf).Sid
        return bool(_EqualSid(client_sid_ptr, expected_sid_ptr))
    except OSError:
        return False
    finally:
        if token.value:
            _CloseHandle(token)
        if not _RevertToSelf():
            raise ctypes.WinError(ctypes.get_last_error())


def _wait_overlapped(pipe_handle, ov, stop_event, timeout_ms):
    handles = (wintypes.HANDLE * 2)(ov.hEvent, stop_event)
    res = _WaitForMultipleObjects(2, handles, False, timeout_ms)
    if res == WAIT_OBJECT_0:
        transferred = wintypes.DWORD(0)
        if not _GetOverlappedResult(pipe_handle, ctypes.byref(ov), ctypes.byref(transferred), False):
            return False, 0, ctypes.get_last_error()
        return True, transferred.value, 0
    _CancelIoEx(pipe_handle, ctypes.byref(ov))
    transferred = wintypes.DWORD(0)
    _GetOverlappedResult(pipe_handle, ctypes.byref(ov), ctypes.byref(transferred), True)
    return False, 0, WAIT_TIMEOUT


def _read_request_line(pipe_handle, stop_event, max_bytes=MAX_REQUEST_BYTES, timeout_ms=IO_TIMEOUT_MS):
    ev = _CreateEventW(None, True, False, None)
    if not ev:
        raise ctypes.WinError(ctypes.get_last_error())
    buf = bytearray()
    chunk = ctypes.create_string_buffer(2048)
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    try:
        while len(buf) <= max_bytes:
            remaining_ms = max(1, int((deadline - time.monotonic()) * 1000))
            _ResetEvent(ev)
            ov = OVERLAPPED()
            ov.hEvent = ev
            read_now = wintypes.DWORD(0)
            ok = _ReadFile(pipe_handle, chunk, min(2048, max_bytes - len(buf) + 1),
                           ctypes.byref(read_now), ctypes.byref(ov))
            if ok:
                count = read_now.value
            else:
                err = ctypes.get_last_error()
                if err == ERROR_IO_PENDING:
                    done, count, wait_err = _wait_overlapped(pipe_handle, ov, stop_event, remaining_ms)
                    if not done:
                        if wait_err == ERROR_BROKEN_PIPE:
                            break
                        return None, 'timeout' if wait_err == WAIT_TIMEOUT else 'io_error'
                elif err == ERROR_BROKEN_PIPE:
                    break
                else:
                    return None, 'io_error'
            if count == 0:
                break
            data = chunk.raw[:count]
            nl = data.find(b'\n')
            if nl >= 0:
                buf.extend(data[:nl])
                if len(buf) > max_bytes:
                    return None, 'too_large'
                return bytes(buf), None
            buf.extend(data)
            if len(buf) > max_bytes:
                return None, 'too_large'
        if not buf:
            return None, 'empty'
        return bytes(buf), None
    finally:
        _CloseHandle(ev)


def _write_all(pipe_handle, payload, stop_event, timeout_ms=IO_TIMEOUT_MS):
    ev = _CreateEventW(None, True, False, None)
    if not ev:
        return False
    view = memoryview(payload)
    offset = 0
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    try:
        while offset < len(payload):
            remaining_ms = max(1, int((deadline - time.monotonic()) * 1000))
            _ResetEvent(ev)
            ov = OVERLAPPED()
            ov.hEvent = ev
            part = bytes(view[offset:offset + 4096])
            written = wintypes.DWORD(0)
            ok = _WriteFile(pipe_handle, part, len(part), ctypes.byref(written), ctypes.byref(ov))
            if ok:
                count = written.value
            else:
                err = ctypes.get_last_error()
                if err == ERROR_IO_PENDING:
                    done, count, _ = _wait_overlapped(pipe_handle, ov, stop_event, remaining_ms)
                    if not done:
                        return False
                else:
                    return False
            if count <= 0:
                return False
            offset += count
        _FlushFileBuffers(pipe_handle)
        return True
    finally:
        _CloseHandle(ev)


class HarnessPipeServer:
    """Async-integrated local Windows Named Pipe server bound to the current user SID."""

    def __init__(self, state_dir, handler, loop=None):
        self.state_dir = Path(state_dir)
        self.handler = handler
        self.loop = loop
        self.pipe_name = pipe_name_for_state_dir(self.state_dir)
        self._sid_text, self._sid_buf, self._sid_ptr = current_user_sid()
        self._sd = None
        self._stop_event = None
        self._thread = None
        self._pool = None
        self._stopped = threading.Event()
        self._first_created = False

    def start(self, loop=None):
        if loop is not None:
            self.loop = loop
        if self.loop is None:
            self.loop = asyncio.get_running_loop()
        if self._thread is not None and self._thread.is_alive():
            return
        self._stopped.clear()
        self._sd = _build_user_only_sd(self._sid_text)
        self._stop_event = _CreateEventW(None, True, False, None)
        if not self._stop_event:
            raise ctypes.WinError(ctypes.get_last_error())
        # Create the initial pipe instance synchronously with FILE_FLAG_FIRST_PIPE_INSTANCE
        # so squatting or duplicate listeners fail fast before accepting traffic.
        initial = self._create_instance(first=True)
        self._first_created = True
        self._pool = ThreadPoolExecutor(max_workers=MAX_PIPE_INSTANCES, thread_name_prefix='harness-ipc')
        self._thread = threading.Thread(
            target=self._accept_loop, args=(initial,), name='harness-pipe-accept', daemon=True)
        self._thread.start()

    def _create_instance(self, first=False):
        sa = SECURITY_ATTRIBUTES()
        sa.nLength = ctypes.sizeof(SECURITY_ATTRIBUTES)
        sa.lpSecurityDescriptor = self._sd
        sa.bInheritHandle = False
        open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED
        if first:
            open_mode |= FILE_FLAG_FIRST_PIPE_INSTANCE
        pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS
        handle = _CreateNamedPipeW(
            self.pipe_name, open_mode, pipe_mode, MAX_PIPE_INSTANCES,
            MAX_REQUEST_BYTES, MAX_REQUEST_BYTES, 1000, ctypes.byref(sa))
        if handle == INVALID_HANDLE_VALUE or not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        return handle

    def _accept_loop(self, initial_handle):
        connect_event = _CreateEventW(None, True, False, None)
        pipe = initial_handle
        try:
            while not self._stopped.is_set():
                if pipe is None:
                    try:
                        pipe = self._create_instance(first=False)
                    except OSError:
                        if self._stopped.wait(0.05):
                            break
                        continue
                _ResetEvent(connect_event)
                ov = OVERLAPPED()
                ov.hEvent = connect_event
                connected = _ConnectNamedPipe(pipe, ctypes.byref(ov))
                if not connected:
                    err = ctypes.get_last_error()
                    if err == ERROR_PIPE_CONNECTED:
                        connected = True
                    elif err == ERROR_IO_PENDING:
                        handles = (wintypes.HANDLE * 2)(connect_event, self._stop_event)
                        wait_res = _WaitForMultipleObjects(2, handles, False, INFINITE)
                        if wait_res == WAIT_OBJECT_0:
                            transferred = wintypes.DWORD(0)
                            connected = bool(_GetOverlappedResult(
                                pipe, ctypes.byref(ov), ctypes.byref(transferred), False))
                        else:
                            _CancelIoEx(pipe, ctypes.byref(ov))
                            transferred = wintypes.DWORD(0)
                            _GetOverlappedResult(pipe, ctypes.byref(ov), ctypes.byref(transferred), True)
                            break
                    else:
                        _CloseHandle(pipe)
                        pipe = None
                        continue
                if connected:
                    client_handle = pipe
                    pipe = None
                    # Immediately create next listening instance to avoid any gap under concurrency.
                    if not self._stopped.is_set():
                        try:
                            pipe = self._create_instance(first=False)
                        except OSError:
                            pipe = None
                    try:
                        self._pool.submit(self._handle_client, client_handle)
                    except RuntimeError:
                        _DisconnectNamedPipe(client_handle)
                        _CloseHandle(client_handle)
        finally:
            if pipe is not None:
                _CloseHandle(pipe)
            if connect_event:
                _CloseHandle(connect_event)

    def _send_json(self, pipe_handle, payload):
        raw = (json.dumps(payload, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
        _write_all(pipe_handle, raw, self._stop_event, timeout_ms=IO_TIMEOUT_MS)

    def _handle_client(self, pipe_handle):
        try:
            if not _verify_client_same_user(pipe_handle, self._sid_ptr):
                self._send_json(pipe_handle, {
                    'ok': False,
                    'status': 'auth_error',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': '仅允许当前登录的同一 Windows 用户发送通知。',
                })
                return
            raw, err = _read_request_line(pipe_handle, self._stop_event)
            if err == 'too_large':
                self._send_json(pipe_handle, {
                    'ok': False,
                    'status': 'invalid_argument',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': f'请求超过最大长度限制（{MAX_REQUEST_BYTES} 字节）。',
                })
                return
            if err or raw is None:
                self._send_json(pipe_handle, {
                    'ok': False,
                    'status': 'ipc_error',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': '读取本机通知请求超时或中断。',
                })
                return
            try:
                req = json.loads(raw.decode('utf-8'))
            except (UnicodeDecodeError, ValueError):
                self._send_json(pipe_handle, {
                    'ok': False,
                    'status': 'invalid_argument',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': '通知请求不是有效的 UTF-8 JSON。',
                })
                return
            if not isinstance(req, dict):
                self._send_json(pipe_handle, {
                    'ok': False,
                    'status': 'invalid_argument',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': '通知请求必须是 JSON 对象。',
                })
                return
            if self.loop.is_closed() or self._stopped.is_set():
                return
            future = asyncio.run_coroutine_threadsafe(self.handler(req), self.loop)
            wait_cap = 35.0
            try:
                reply = future.result(timeout=wait_cap)
            except TimeoutError:
                future.cancel()
                reply = {
                    'ok': False,
                    'status': 'ipc_error',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': '等待本机服务响应超时。',
                }
            except Exception:
                reply = {
                    'ok': False,
                    'status': 'ipc_error',
                    'queued': False,
                    'phoneConfirmed': False,
                    'message': '本机通知处理异常。',
                }
            self._send_json(pipe_handle, reply)
        finally:
            _DisconnectNamedPipe(pipe_handle)
            _CloseHandle(pipe_handle)

    def stop(self):
        self._stopped.set()
        if self._stop_event:
            _SetEvent(self._stop_event)
        if self._thread is not None:
            self._thread.join(timeout=3.0)
            self._thread = None
        if self._pool is not None:
            self._pool.shutdown(wait=True, cancel_futures=True)
            self._pool = None
        if self._stop_event:
            _CloseHandle(self._stop_event)
            self._stop_event = None
        if self._sd:
            _LocalFree(self._sd)
            self._sd = None
        self._first_created = False
