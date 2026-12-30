"""Shared input-desktop check for video capture, control and clipboard operations."""
import ctypes
from ctypes import wintypes
from functools import lru_cache
import sys


@lru_cache(maxsize=1)
def _api():
    # Cache function bindings only. Always read the active desktop again.
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    open_desk = user32.OpenInputDesktop
    open_desk.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    open_desk.restype = wintypes.HANDLE
    close_desk = user32.CloseDesktop
    close_desk.argtypes = (wintypes.HANDLE,)
    close_desk.restype = wintypes.BOOL
    get_info = user32.GetUserObjectInformationW
    get_info.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p,
                         wintypes.DWORD, ctypes.POINTER(wintypes.DWORD))
    get_info.restype = wintypes.BOOL
    return open_desk, get_info, close_desk


def unlocked() -> bool:
    """Reject secure or unknown Windows input desktops."""
    if sys.platform != "win32":
        return True
    try:
        open_desk, get_info, close_desk = _api()
        desk = open_desk(0, False, 0x0001)
        if not desk:
            return False
        try:
            buf = ctypes.create_unicode_buffer(128)
            needed = wintypes.DWORD(0)
            if not get_info(desk, 2, buf, ctypes.sizeof(buf), ctypes.byref(needed)):
                return False
            return buf.value.lower() == "default"
        finally:
            close_desk(desk)
    except Exception:
        return False
