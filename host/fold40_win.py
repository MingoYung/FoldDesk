"""Verify the current user's pinned FoldDesk signaling core, including both sides of the local TCP connection."""
import ctypes as c
from ctypes import wintypes as w
import hashlib
import ipaddress
import os
from pathlib import Path
import stat
import struct

from fold40_trust import LOOPBACK, PORT, RECORD, require

K = c.WinDLL('kernel32', use_last_error=True)
A = c.WinDLL('advapi32', use_last_error=True)
S = c.WinDLL('shell32', use_last_error=True)
I = c.WinDLL('iphlpapi', use_last_error=True)
N = c.WinDLL('ntdll', use_last_error=True)
P = c.c_void_p
U = w.DWORD
H = w.HANDLE
PU = c.POINTER(U)


def fn(dll, name, result, *params):
    f = getattr(dll, name)
    f.argtypes, f.restype = params, result
    return f


OpenProcess = fn(K, 'OpenProcess', H, U, w.BOOL, U)
Close = fn(K, 'CloseHandle', w.BOOL, H)
Wait = fn(K, 'WaitForSingleObject', U, H, U)
GetTimes = fn(K, 'GetProcessTimes', w.BOOL, H, P, P, P, P)
GetPath = fn(K, 'QueryFullProcessImageNameW', w.BOOL, H, U, w.LPWSTR, PU)
GetSession = fn(K, 'ProcessIdToSessionId', w.BOOL, U, PU)
Current = fn(K, 'GetCurrentProcess', H)
Token = fn(A, 'OpenProcessToken', w.BOOL, H, U, c.POINTER(H))
Information = fn(A, 'GetTokenInformation', w.BOOL, H, U, P, U, PU)
SameSid = fn(A, 'EqualSid', w.BOOL, P, P)
LocalRoot = fn(S, 'SHGetFolderPathW', w.LONG, H, c.c_int, H, U, w.LPWSTR)
Args = fn(S, 'CommandLineToArgvW', c.POINTER(w.LPWSTR), w.LPCWSTR, c.POINTER(c.c_int))
Free = fn(K, 'LocalFree', P, P)
QueryInfo = fn(N, 'NtQueryInformationProcess', w.LONG, H, U, P, U, PU)
TcpTable = fn(I, 'GetExtendedTcpTable', U, P, PU, w.BOOL, U, U, U)
CreateEvent = fn(K, 'CreateEventW', H, P, w.BOOL, w.BOOL, w.LPCWSTR)
ResetEvent = fn(K, 'ResetEvent', w.BOOL, H)


class OpenStatus:
    """Local telemetry only. Never used to grant access or mark the phone as connected."""
    def __init__(self):
        self.handle = CreateEvent(None, True, True, 'Local\\FoldDesk.N100.Open.' + str(os.getpid()))

    def close(self):
        if self.handle:
            ResetEvent(self.handle)
            Close(self.handle)
            self.handle = None


def session(pid):
    result = U()
    require(GetSession(pid, c.byref(result)))
    return result.value


def user(proc):
    token, needed = H(), U()
    require(Token(proc, 8, c.byref(token)))
    try:
        buf = c.create_string_buffer(512)
        require(Information(token, 1, buf, len(buf), c.byref(needed)))
        return buf
    finally:
        Close(token)


def cmdline(proc):
    # ProcessCommandLineInformation is queried without opening the remote process for memory reads.
    buf = c.create_string_buffer(65536)
    used = U()
    require(QueryInfo(proc, 60, buf, len(buf), c.byref(used)) == 0)
    size, _, ptr = struct.unpack_from('@HH P', buf)
    require(0 < size <= 32768 and not size % 2 and used.value <= len(buf))
    require(c.addressof(buf) <= ptr and ptr + size <= c.addressof(buf) + used.value)
    command = c.wstring_at(ptr, size // 2)
    require('\x00' not in command)
    n = c.c_int()
    argv = Args(command, c.byref(n))
    require(bool(argv))
    try:
        require(n.value == 5)
        return [argv[i] for i in range(n.value)]
    finally:
        Free(argv)


def rows():
    for family, stride in ((2, 24), (23, 56)):
        n = U()
        require(TcpTable(None, c.byref(n), False, family, 5, 0) in (0, 122))
        require(4 <= n.value <= 16 * 1024 * 1024)
        buf = c.create_string_buffer(n.value + 65536)
        n.value = len(buf)
        require(TcpTable(buf, c.byref(n), False, family, 5, 0) == 0)
        total, = struct.unpack_from('<I', buf)
        require(4 + stride * total <= len(buf))
        for pos in range(4, 4 + stride * total, stride):
            start = pos + (8 if family == 2 else 20)
            if struct.unpack_from('!H', buf, start)[0] != PORT:
                continue
            if family == 2:
                state, local, _, other, _, pid = struct.unpack_from('<I4sI4sII', buf, pos)
                remote_port, = struct.unpack_from('!H', buf, pos + 16)
            else:
                local, _, _, other, _, _, state, pid = struct.unpack_from('<16sII16sIII', buf, pos)
                remote_port, = struct.unpack_from('!H', buf, pos + 44)
            yield state, str(ipaddress.ip_address(local)), str(ipaddress.ip_address(other)), remote_port, pid


def inspect_owner(table, pid, port):
    listeners = [(address, owner) for state, address, _, _, owner in table if state == 2]
    require(listeners == [(LOOPBACK, pid)])
    if port is not None:
        accepted = [(addr, peer, owner) for state, addr, peer, number, owner in table
                    if number == port and state == 5]
        require(accepted == [(LOOPBACK, LOOPBACK, pid)])


def safe(path, directory=False):
    info = path.lstat()
    require(not info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
    return info


class WindowsScope:
    def __init__(self):
        self.proc = None
        name = c.create_unicode_buffer(260)
        require(LocalRoot(None, 0x1c, None, 0, name) == 0)
        self.root = Path(name.value) / 'Mihomo-N100' / 'fold40'
        require(self.root.is_absolute() and self.root.resolve() == self.root)
        for path in [self.root, *self.root.parents]:
            safe(path, True)
        self.entry = self.root / RECORD

    def record(self):
        before = safe(self.entry)
        require(0 < before.st_size <= 1024)
        with self.entry.open('rb') as f:
            identity = os.fstat(f.fileno())
            raw = f.read(1025)
        after = safe(self.entry)
        require(os.path.samestat(before, identity) and os.path.samestat(identity, after))
        require(before.st_mtime_ns == after.st_mtime_ns and len(raw) == after.st_size)
        return raw, (after.st_dev, after.st_ino, after.st_mtime_ns)

    def bind(self, pid, stamp, pair):
        self.proc = OpenProcess(0x101000, False, pid)  # SYNCHRONIZE, QUERY_LIMITED_INFORMATION
        self.pid = pid
        require(self.proc and self.alive())
        times = (c.c_ulonglong * 4)()
        require(GetTimes(self.proc, *(c.byref(times, i * 8) for i in range(4))) and times[0] == stamp)
        require(session(pid) == session(os.getpid()))
        me, them = user(Current()), user(self.proc)
        require(SameSid(P.from_buffer(me), P.from_buffer(them)))
        exe, cfg = self.root / 'mihomo.exe', self.root / 'fold.yaml'
        path, count = c.create_unicode_buffer(32768), U(32768)
        require(GetPath(self.proc, 0, path, c.byref(count)) and Path(path.value) == exe)
        args = cmdline(self.proc)
        require(args[1::2] == ['-d', '-f'] and list(map(Path, args[::2])) == [exe, self.root, cfg])
        self.pins = []
        for q, digest in zip((exe, cfg), pair):
            before = safe(q)
            with q.open('rb') as f:
                require(os.path.samestat(before, os.fstat(f.fileno())))
                require(hashlib.file_digest(f, 'sha256').hexdigest().upper() == digest)
            self.pins.append((q, before))
        require(self.alive())

    def alive(self):
        if not self.proc or Wait(self.proc, 0) != 258:
            return False
        for path, prev in getattr(self, 'pins', ()):
            curr = safe(path)
            require(os.path.samestat(prev, curr) and curr.st_mtime_ns == prev.st_mtime_ns
                    and curr.st_size == prev.st_size)
        return True

    def owner(self, port):
        require(self.alive())
        inspect_owner(list(rows()), self.pid, port)
        require(self.alive())

    def close(self):
        if self.proc:
            Close(self.proc)
            self.proc = None
