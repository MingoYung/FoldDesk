"""Run only FoldDesk itself under a medium-integrity, non-administrative user token."""
import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import subprocess
import sys
import winreg


P, H, D = w.LPVOID, w.HANDLE, w.DWORD
adv = c.WinDLL("advapi32", use_last_error=True)
kernel = c.WinDLL("kernel32", use_last_error=True)
user = c.WinDLL("user32", use_last_error=True)
crypt = c.WinDLL("crypt32", use_last_error=True)


def api(lib, name, result, *arguments):
    call = getattr(lib, name)
    call.argtypes, call.restype = arguments, result
    return call


class Group(c.Structure):
    _fields_ = [("sid", P), ("attributes", D)]


class Groups(c.Structure):
    _fields_ = [("count", D), ("rows", Group * 1)]


class Startup(c.Structure):
    _fields_ = [("cb", D), ("reserved", w.LPWSTR), ("desktop", w.LPWSTR), ("title", w.LPWSTR),
                ("x", D), ("y", D), ("width", D), ("height", D), ("columns", D), ("rows", D),
                ("fill", D), ("flags", D), ("show", w.WORD), ("reserved_size", w.WORD), ("reserved_ptr", P),
                ("stdin", H), ("stdout", H), ("stderr", H)]


class Process(c.Structure):
    _fields_ = [("process", H), ("thread", H), ("pid", D), ("tid", D)]


class Blob(c.Structure):
    _fields_ = [("size", D), ("data", P)]


token_info = api(adv, "GetTokenInformation", w.BOOL, H, D, P, D, c.POINTER(D))
open_token = api(adv, "OpenProcessToken", w.BOOL, H, D, c.POINTER(H))
get_process = api(kernel, "GetCurrentProcess", H)
open_process = api(kernel, "OpenProcess", H, D, w.BOOL, D)
close = api(kernel, "CloseHandle", w.BOOL, H)
shell_window = api(user, "GetShellWindow", w.HWND)
window_pid = api(user, "GetWindowThreadProcessId", D, w.HWND, c.POINTER(D))
is_sid = api(adv, "IsWellKnownSid", w.BOOL, P, c.c_int)
subcount = api(adv, "GetSidSubAuthorityCount", c.POINTER(c.c_ubyte), P)
sub = api(adv, "GetSidSubAuthority", c.POINTER(D), P, D)
create_level = api(adv, "SaferCreateLevel", w.BOOL, D, D, D, c.POINTER(H), P)
restrict = api(adv, "SaferComputeTokenFromLevel", w.BOOL, H, H, c.POINTER(H), D, P)
close_level = api(adv, "SaferCloseLevel", w.BOOL, H)
make_sid = api(adv, "ConvertStringSidToSidW", w.BOOL, w.LPCWSTR, c.POINTER(P))
sid_len = api(adv, "GetLengthSid", D, P)
set_info = api(adv, "SetTokenInformation", w.BOOL, H, D, P, D)
free = api(kernel, "LocalFree", H, H)
launch = api(adv, "CreateProcessAsUserW", w.BOOL, H, w.LPCWSTR, w.LPWSTR, P, P, w.BOOL, D,
             P, w.LPCWSTR, c.POINTER(Startup), c.POINTER(Process))
wait = api(kernel, "WaitForSingleObject", D, H, D)
exit_code = api(kernel, "GetExitCodeProcess", w.BOOL, H, c.POINTER(D))


def require(ok):
    if not ok:
        raise c.WinError(c.get_last_error())
    return ok


def info(token, kind):
    size = D()
    token_info(token, kind, None, 0, c.byref(size))
    if not size.value:
        raise c.WinError(c.get_last_error())
    data = c.create_string_buffer(size.value)
    require(token_info(token, kind, data, size, c.byref(size)))
    return data


def token_integrity(token):
    mandatory = info(token, 25)  # TokenIntegrityLevel
    sid = Group.from_buffer(mandatory).sid
    return int(sub(sid, subcount(sid)[0] - 1)[0])


def desktop_shell_integrity():
    hwnd = shell_window()
    if hwnd:
        pid = D(0)
        window_pid(hwnd, c.byref(pid))
        if pid.value:
            proc = open_process(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
            if proc:
                tok = H()
                try:
                    if open_token(proc, 0x0008, c.byref(tok)):
                        rid = token_integrity(tok)
                        if rid in (0x2000, 0x3000):
                            return rid
                except OSError:
                    pass
                finally:
                    if tok:
                        close(tok)
                    close(proc)
    try:
        with winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System",
            access=winreg.KEY_READ,
        ) as key:
            lua, _ = winreg.QueryValueEx(key, "EnableLUA")
            if lua == 0:
                return 0x3000
    except OSError:
        pass
    return 0x2000


def standard(token):
    level = token_integrity(token)
    membership = info(token, 2)
    groups = (Group * D.from_buffer(membership).value).from_buffer(membership, Groups.rows.offset)
    enabled_admin = any(is_sid(g.sid, 26) and g.attributes & 4 for g in groups)
    ui_access = D.from_buffer(info(token, 26)).value
    if ui_access:
        return False
    if level == 0x2000 and not enabled_admin:
        return True
    # When the interactive desktop shell (explorer.exe) itself runs at High (0x3000) — e.g. built-in
    # Administrator or UAC disabled — matching High avoids Windows UIPI silently dropping SendInput.
    if level == 0x3000 and desktop_shell_integrity() == 0x3000:
        return True
    return False


def restrict_current():
    level, token, sid = H(), H(), P()
    try:
        require(create_level(1, 0x20000, 1, c.byref(level), None))  # SAFER_LEVELID_NORMALUSER
        require(restrict(level, None, c.byref(token), 0, None))
        require(make_sid("S-1-16-8192", c.byref(sid)))
        label = Group(sid, 0x20)
        require(set_info(token, 25, c.byref(label), c.sizeof(label) + sid_len(sid)))
        if not standard(token) or D.from_buffer(info(token, 3)).value > 1:
            raise RuntimeError("Windows 未生成预期的普通用户令牌，主机已停止。")
        return token
    except BaseException:
        if token:
            close(token)
        raise
    finally:
        if sid:
            free(sid)
        if level:
            close_level(level)


def check_desktop_dpapi():
    open_desktop = api(user, "OpenInputDesktop", H, D, w.BOOL, D)
    close_desktop = api(user, "CloseDesktop", w.BOOL, H)
    desk = require(open_desktop(0, False, 1))  # DESKTOP_READOBJECTS
    close_desktop(desk)
    protect = api(crypt, "CryptProtectData", w.BOOL, c.POINTER(Blob), w.LPCWSTR, P, P, P, D, c.POINTER(Blob))
    unprotect = api(crypt, "CryptUnprotectData", w.BOOL, c.POINTER(Blob), P, P, P, P, D, c.POINTER(Blob))
    sample = c.create_string_buffer(b"FoldDesk local permission check")
    plain = Blob(c.sizeof(sample), c.cast(sample, P))
    encrypted, recovered = Blob(), Blob()
    try:
        require(protect(c.byref(plain), None, None, None, None, 1, c.byref(encrypted)))
        require(unprotect(c.byref(encrypted), None, None, None, None, 1, c.byref(recovered)))
        if c.string_at(recovered.data, recovered.size) != sample.raw:
            raise RuntimeError("普通用户的 DPAPI 自检失败。")
    finally:
        if encrypted.data:
            free(encrypted.data)
        if recovered.data:
            free(recovered.data)


def prepare_foreground(argv, *, check_only=False):
    """Return True when the parent handed off, or the no-network diagnostic completed."""
    current = H()
    require(open_token(get_process(), 8, c.byref(current)))
    try:
        low = standard(current)
    finally:
        close(current)
    if low:
        if check_only:
            check_desktop_dpapi()
            print("普通权限验证通过，当前用户 DPAPI 和交互桌面可用。")
        return check_only
    if os.getenv("FOLDDESK_STANDARD_CHILD") == "1":
        raise RuntimeError("子进程仍未满足普通权限要求，已停止启动。")
    executable = str(Path(sys.executable).resolve(strict=True))
    own_entry = [] if getattr(sys, "frozen", False) else [str(Path(__file__).with_name("direct_host.py").resolve(strict=True))]
    # The application has already parsed argv. There is no shell or user-selectable executable.
    cmd = c.create_unicode_buffer(subprocess.list2cmdline([executable, *own_entry, *argv]))
    env = dict(os.environ, FOLDDESK_STANDARD_CHILD="1", PYINSTALLER_RESET_ENVIRONMENT="1")
    env_block = c.create_unicode_buffer("\0".join(f"{k}={v}" for k,v in sorted(env.items(), key=lambda kv: kv[0].upper()))+"\0")
    startup = Startup()
    startup.cb = c.sizeof(startup)
    startup.desktop = "winsta0\\default"
    proc = Process()
    token = restrict_current()
    try:
        # Diagnostics are synchronous and headless. A live session always gets a visible console.
        flags = 0x400 | (0x08000000 if check_only else 0x10)  # UNICODE_ENV plus NO_WINDOW / NEW_CONSOLE
        require(launch(token, executable, cmd, None, None, False, flags, env_block,
                       str(Path(executable).parent), c.byref(startup), c.byref(proc)))
        if check_only:
            if wait(proc.process, 60000) != 0:
                raise RuntimeError("普通权限自检未按时结束。")
            result = D()
            require(exit_code(proc.process, c.byref(result)))
            if result.value != 0:
                raise RuntimeError(f"普通权限自检未通过（状态 {result.value}）。")
            print("独立普通权限进程验证通过，当前用户 DPAPI 和交互桌面可用。")
        return True
    finally:
        close(token)
        if proc.thread:
            close(proc.thread)
        if proc.process:
            close(proc.process)
