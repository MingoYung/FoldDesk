"""Low-latency Windows DXGI Desktop Duplication capture with cursor compositing."""
import ctypes
from ctypes import wintypes
import uuid

import av
import numpy as np


DXGI_ERROR_WAIT_TIMEOUT = 0x887A0027
DXGI_ERROR_ACCESS_LOST = 0x887A0026
DXGI_FORMAT_B8G8R8A8_UNORM = 87
D3D11_USAGE_STAGING = 3
D3D11_CPU_ACCESS_READ = 0x20000
D3D11_MAP_READ = 1
D3D11_SDK_VERSION = 7


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]

    @classmethod
    def from_str(cls, text):
        u = uuid.UUID(text)
        return cls(u.time_low, u.time_mid, u.time_hi_version, (ctypes.c_ubyte * 8)(*u.bytes[8:]))


IID_IDXGIFactory1 = _GUID.from_str("770aae78-f26f-4dba-a829-253c83d1b387")
IID_IDXGIOutput1 = _GUID.from_str("00cddea8-939b-4b83-a340-a685226666cc")
IID_ID3D11Texture2D = _GUID.from_str("6f15aaf2-d208-4e89-9ab4-489535d34f9c")


class _DXGI_OUTPUT_DESC(ctypes.Structure):
    _fields_ = [
        ("DeviceName", wintypes.WCHAR * 32),
        ("DesktopCoordinates", wintypes.RECT),
        ("AttachedToDesktop", wintypes.BOOL),
        ("Rotation", wintypes.UINT),
        ("Monitor", wintypes.HANDLE),
    ]


class _DXGI_OUTDUPL_POINTER_POSITION(ctypes.Structure):
    _fields_ = [("Position", wintypes.POINT), ("Visible", wintypes.BOOL)]


class _DXGI_OUTDUPL_FRAME_INFO(ctypes.Structure):
    _fields_ = [
        ("LastPresentTime", ctypes.c_int64),
        ("LastMouseUpdateTime", ctypes.c_int64),
        ("AccumulatedFrames", wintypes.UINT),
        ("RectsCoalesced", wintypes.BOOL),
        ("ProtectedContentMaskedOut", wintypes.BOOL),
        ("PointerPosition", _DXGI_OUTDUPL_POINTER_POSITION),
        ("TotalMetadataBufferSize", wintypes.UINT),
        ("PointerShapeBufferSize", wintypes.UINT),
    ]


class _D3D11_TEXTURE2D_DESC(ctypes.Structure):
    _fields_ = [
        ("Width", wintypes.UINT),
        ("Height", wintypes.UINT),
        ("MipLevels", wintypes.UINT),
        ("ArraySize", wintypes.UINT),
        ("Format", wintypes.UINT),
        ("SampleCount", wintypes.UINT),
        ("SampleQuality", wintypes.UINT),
        ("Usage", wintypes.UINT),
        ("BindFlags", wintypes.UINT),
        ("CPUAccessFlags", wintypes.UINT),
        ("MiscFlags", wintypes.UINT),
    ]


class _D3D11_MAPPED_SUBRESOURCE(ctypes.Structure):
    _fields_ = [
        ("pData", ctypes.c_void_p),
        ("RowPitch", wintypes.UINT),
        ("DepthPitch", wintypes.UINT),
    ]


class _CursorInfo(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("handle", wintypes.HANDLE),
        ("position", wintypes.POINT),
    ]


class _IconInfo(ctypes.Structure):
    _fields_ = [
        ("icon", wintypes.BOOL),
        ("x_hotspot", wintypes.DWORD),
        ("y_hotspot", wintypes.DWORD),
        ("mask", wintypes.HBITMAP),
        ("color", wintypes.HBITMAP),
    ]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


def _com_call(ptr, index, restype, *argtypes):
    vtbl = ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    fn = ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *argtypes)(vtbl[index])
    return lambda *args: fn(ptr, *args)


def _release(ptr):
    if ptr and ptr.value:
        try:
            _com_call(ptr, 2, wintypes.ULONG)()
        except Exception:
            pass
        ptr.value = None


def _build_default_arrow():
    """Crisp 16x22 white-with-black-outline pointer sprite as fallback (BGRA)."""
    rows = [
        "K...............",
        "KK..............",
        "KWK.............",
        "KWWK............",
        "KWWWK...........",
        "KWWWWK..........",
        "KWWWWWK.........",
        "KWWWWWWK........",
        "KWWWWWWWK.......",
        "KWWWWWWWWK......",
        "KWWWWWWWWWK.....",
        "KWWWWWWWWWWK....",
        "KWWWWWWKKKKKK...",
        "KWWWKWWK........",
        "KWWK.KWWK.......",
        "KWK..KWWK.......",
        "KK....KWWK......",
        "K.....KWWK......",
        ".......KWWK.....",
        ".......KWWK.....",
        "........KK......",
    ]
    h, w = len(rows), len(rows[0])
    img = np.zeros((h, w, 4), dtype=np.uint8)
    for y, line in enumerate(rows):
        for x, ch in enumerate(line):
            if ch == "K":
                img[y, x] = (16, 16, 16, 255)
            elif ch == "W":
                img[y, x] = (255, 255, 255, 255)
    return img, 0, 0


class _CursorRenderer:
    """Caches Windows HCURSOR icons as premultiplied BGRA sprites for <0.05ms blitting."""

    def __init__(self):
        self.user32 = ctypes.windll.user32
        self.gdi32 = ctypes.windll.gdi32
        self.user32.GetDC.argtypes = (wintypes.HWND,)
        self.user32.GetDC.restype = wintypes.HDC
        self.user32.ReleaseDC.argtypes = (wintypes.HWND, wintypes.HDC)
        self.user32.ReleaseDC.restype = ctypes.c_int
        self.user32.GetCursorInfo.argtypes = (ctypes.POINTER(_CursorInfo),)
        self.user32.GetCursorInfo.restype = wintypes.BOOL
        self.user32.GetCursorPos.argtypes = (ctypes.POINTER(wintypes.POINT),)
        self.user32.GetCursorPos.restype = wintypes.BOOL
        self.user32.GetIconInfo.argtypes = (wintypes.HANDLE, ctypes.POINTER(_IconInfo))
        self.user32.GetIconInfo.restype = wintypes.BOOL
        self.user32.DrawIconEx.argtypes = (
            wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.HANDLE,
            ctypes.c_int, ctypes.c_int, wintypes.UINT, wintypes.HBRUSH, wintypes.UINT,
        )
        self.user32.DrawIconEx.restype = wintypes.BOOL
        self.gdi32.CreateCompatibleDC.argtypes = (wintypes.HDC,)
        self.gdi32.CreateCompatibleDC.restype = wintypes.HDC
        self.gdi32.DeleteDC.argtypes = (wintypes.HDC,)
        self.gdi32.DeleteDC.restype = wintypes.BOOL
        self.gdi32.CreateDIBSection.argtypes = (
            wintypes.HDC, ctypes.c_void_p, wintypes.UINT,
            ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD,
        )
        self.gdi32.CreateDIBSection.restype = wintypes.HBITMAP
        self.gdi32.SelectObject.argtypes = (wintypes.HDC, wintypes.HGDIOBJ)
        self.gdi32.SelectObject.restype = wintypes.HGDIOBJ
        self.gdi32.DeleteObject.argtypes = (wintypes.HGDIOBJ,)
        self.gdi32.DeleteObject.restype = wintypes.BOOL
        self._fallback = _build_default_arrow()
        self._cache = {}
        self._last_pos = (-1, -1, None)

    def current_state(self, left, top):
        info = _CursorInfo(size=ctypes.sizeof(_CursorInfo))
        if self.user32.GetCursorInfo(ctypes.byref(info)) and info.flags == 1:
            return info.position.x - left, info.position.y - top, info.handle
        pt = wintypes.POINT()
        if self.user32.GetCursorPos(ctypes.byref(pt)):
            return pt.x - left, pt.y - top, None
        return -1, -1, None

    def _rasterize_handle(self, handle):
        if handle in self._cache:
            return self._cache[handle]
        if len(self._cache) > 64:
            self._cache.clear()
        icon = _IconInfo()
        if not handle or not self.user32.GetIconInfo(handle, ctypes.byref(icon)):
            return self._fallback
        hx, hy = int(icon.x_hotspot), int(icon.y_hotspot)
        for bmp in (icon.mask, icon.color):
            if bmp:
                self.gdi32.DeleteObject(bmp)

        size = 32
        screen_dc = self.user32.GetDC(None)
        if not screen_dc:
            return self._fallback
        mem_dc = self.gdi32.CreateCompatibleDC(screen_dc)
        if not mem_dc:
            self.user32.ReleaseDC(None, screen_dc)
            return self._fallback
        try:
            def render_on(bg_val):
                bmi = _BITMAPINFOHEADER()
                bmi.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
                bmi.biWidth = size
                bmi.biHeight = -size
                bmi.biPlanes = 1
                bmi.biBitCount = 32
                bits = ctypes.c_void_p()
                dib = self.gdi32.CreateDIBSection(mem_dc, ctypes.byref(bmi), 0, ctypes.byref(bits), None, 0)
                if not dib or not bits.value:
                    return None
                old = self.gdi32.SelectObject(mem_dc, dib)
                try:
                    ctypes.memset(bits.value, bg_val, size * size * 4)
                    self.user32.DrawIconEx(mem_dc, 0, 0, handle, size, size, 0, None, 3)
                    arr = np.empty((size, size, 4), dtype=np.uint8)
                    ctypes.memmove(arr.ctypes.data, bits.value, size * size * 4)
                    return arr
                finally:
                    self.gdi32.SelectObject(mem_dc, old)
                    self.gdi32.DeleteObject(dib)

            # Render onto black and white backgrounds to recover exact per-pixel alpha
            # (handles both 32-bit RGBA cursors and monochrome XOR I-beam/crosshair cursors!).
            on_black = render_on(0)
            on_white = render_on(255)
            if on_black is None or on_white is None:
                return self._fallback
            b_f = on_black[:, :, :3].astype(np.int16)
            w_f = on_white[:, :, :3].astype(np.int16)
            # Standard alpha: on_white - on_black = (1 - alpha) * 255
            diff = w_f - b_f
            # Transparent pixels have diff == 255; opaque pixels have diff == 0; XOR inverted have diff == -255
            alpha = np.clip(255 - diff.mean(axis=2), 0, 255).astype(np.uint8)
            if alpha.max() < 16:
                self._cache[handle] = self._fallback
                return self._fallback
            sprite = np.zeros((size, size, 4), dtype=np.uint8)
            # For XOR inverted pixels (like I-beam text cursor), draw high-contrast crisp white/dark
            xor_mask = diff.mean(axis=2) < -64
            sprite[:, :, :3] = on_black[:, :, :3]
            sprite[:, :, 3] = alpha
            if xor_mask.any():
                sprite[xor_mask, :3] = 240
                sprite[xor_mask, 3] = 255
            # Crop tightly to non-transparent bounding box for ultra-fast blit
            ys, xs = np.where(sprite[:, :, 3] > 8)
            if len(xs) == 0:
                self._cache[handle] = self._fallback
                return self._fallback
            y0, y1 = int(ys.min()), int(ys.max()) + 1
            x0, x1 = int(xs.min()), int(xs.max()) + 1
            cropped = sprite[y0:y1, x0:x1].copy()
            res = (cropped, max(0, hx - x0), max(0, hy - y0))
            self._cache[handle] = res
            return res
        finally:
            self.gdi32.DeleteDC(mem_dc)
            self.user32.ReleaseDC(None, screen_dc)

    def paint_onto(self, bgra, left, top):
        try:
            cx, cy, handle = self.current_state(left, top)
            h, w, _ = bgra.shape
            if not (0 <= cx < w and 0 <= cy < h):
                return None
            try:
                sprite, hx, hy = self._rasterize_handle(handle) if handle else self._fallback
            except Exception:
                sprite, hx, hy = self._fallback
            sh, sw, _ = sprite.shape
            dx0 = cx - hx
            dy0 = cy - hy
            sx0 = max(0, -dx0)
            sy0 = max(0, -dy0)
            sx1 = min(sw, w - dx0)
            sy1 = min(sh, h - dy0)
            if sx0 >= sx1 or sy0 >= sy1:
                return None
            tx0, ty0 = dx0 + sx0, dy0 + sy0
            tx1, ty1 = dx0 + sx1, dy0 + sy1
            patch = sprite[sy0:sy1, sx0:sx1]
            a = patch[:, :, 3:4].astype(np.uint16)
            inv = 255 - a
            dst = bgra[ty0:ty1, tx0:tx1, :3].astype(np.uint16)
            src = patch[:, :, :3].astype(np.uint16)
            bgra[ty0:ty1, tx0:tx1, :3] = ((src * a + dst * inv + 127) // 255).astype(np.uint8)
            return (tx0, ty0, tx1, ty1)
        except Exception:
            return None


class DxgiDesktopCapture:
    """Zero-GDI-stall Windows DXGI Desktop Duplication for primary display."""

    def __init__(self):
        self._dxgi = ctypes.windll.dxgi
        self._d3d11 = ctypes.windll.d3d11
        self._dxgi.CreateDXGIFactory1.argtypes = (
            ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p),
        )
        self._dxgi.CreateDXGIFactory1.restype = ctypes.c_long
        self._d3d11.D3D11CreateDevice.argtypes = (
            ctypes.c_void_p, wintypes.UINT, wintypes.HMODULE, wintypes.UINT,
            ctypes.c_void_p, wintypes.UINT, wintypes.UINT,
            ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(wintypes.UINT), ctypes.POINTER(ctypes.c_void_p),
        )
        self._d3d11.D3D11CreateDevice.restype = ctypes.c_long
        self._device = ctypes.c_void_p()
        self._context = ctypes.c_void_p()
        self._dupl = ctypes.c_void_p()
        self._staging = ctypes.c_void_p()
        self.width = 0
        self.height = 0
        self.left = 0
        self.top = 0
        self._clean = None
        self._work = None
        self._last_cursor_rect = None
        self._last_cursor_state = None
        self._has_desktop = False
        self._cursor = _CursorRenderer()
        self._init_duplication()

    def _init_duplication(self):
        factory = ctypes.c_void_p()
        hr = self._dxgi.CreateDXGIFactory1(ctypes.byref(IID_IDXGIFactory1), ctypes.byref(factory))
        if hr != 0:
            raise OSError(f"CreateDXGIFactory1 failed: 0x{hr & 0xffffffff:08x}")
        try:
            adapter_idx = 0
            while True:
                adapter = ctypes.c_void_p()
                if _com_call(factory, 12, ctypes.c_long, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))(
                    adapter_idx, ctypes.byref(adapter)
                ) != 0:
                    break
                try:
                    out_idx = 0
                    while True:
                        output = ctypes.c_void_p()
                        if _com_call(adapter, 7, ctypes.c_long, wintypes.UINT, ctypes.POINTER(ctypes.c_void_p))(
                            out_idx, ctypes.byref(output)
                        ) != 0:
                            break
                        try:
                            desc = _DXGI_OUTPUT_DESC()
                            if _com_call(output, 7, ctypes.c_long, ctypes.POINTER(_DXGI_OUTPUT_DESC))(
                                ctypes.byref(desc)
                            ) == 0 and desc.AttachedToDesktop:
                                r = desc.DesktopCoordinates
                                if r.left == 0 and r.top == 0 and r.right > r.left and r.bottom > r.top:
                                    self._attach_output(adapter, output, r)
                                    return
                        finally:
                            _release(output)
                        out_idx += 1
                finally:
                    _release(adapter)
                adapter_idx += 1
            raise OSError("No primary DXGI desktop output found.")
        finally:
            _release(factory)

    def _attach_output(self, adapter, output, rect):
        fl = wintypes.UINT()
        hr = self._d3d11.D3D11CreateDevice(
            adapter, 0, None, 0, None, 0, D3D11_SDK_VERSION,
            ctypes.byref(self._device), ctypes.byref(fl), ctypes.byref(self._context),
        )
        if hr != 0:
            raise OSError(f"D3D11CreateDevice failed: 0x{hr & 0xffffffff:08x}")
        output1 = ctypes.c_void_p()
        hr = _com_call(output, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
            ctypes.byref(IID_IDXGIOutput1), ctypes.byref(output1)
        )
        if hr != 0:
            self.close()
            raise OSError(f"QueryInterface(IDXGIOutput1) failed: 0x{hr & 0xffffffff:08x}")
        try:
            hr = _com_call(output1, 22, ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(
                self._device, ctypes.byref(self._dupl)
            )
            if hr != 0:
                self.close()
                raise OSError(f"DuplicateOutput failed: 0x{hr & 0xffffffff:08x}")
        finally:
            _release(output1)

        self.left = int(rect.left)
        self.top = int(rect.top)
        self.width = int(rect.right - rect.left)
        self.height = int(rect.bottom - rect.top)
        tex_desc = _D3D11_TEXTURE2D_DESC(
            self.width, self.height, 1, 1, DXGI_FORMAT_B8G8R8A8_UNORM,
            1, 0, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ, 0,
        )
        hr = _com_call(
            self._device, 5, ctypes.c_long,
            ctypes.POINTER(_D3D11_TEXTURE2D_DESC), ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p),
        )(ctypes.byref(tex_desc), None, ctypes.byref(self._staging))
        if hr != 0:
            self.close()
            raise OSError(f"CreateTexture2D(staging) failed: 0x{hr & 0xffffffff:08x}")
        self._clean = np.empty((self.height, self.width, 4), dtype=np.uint8)
        self._work = np.empty((self.height, self.width, 4), dtype=np.uint8)
        self._has_desktop = False

    def _copy_surface_to_clean(self, resource_ptr):
        tex = ctypes.c_void_p()
        hr = _com_call(resource_ptr, 0, ctypes.c_long, ctypes.POINTER(_GUID), ctypes.POINTER(ctypes.c_void_p))(
            ctypes.byref(IID_ID3D11Texture2D), ctypes.byref(tex)
        )
        if hr != 0:
            raise OSError(f"QueryInterface(ID3D11Texture2D) failed: 0x{hr & 0xffffffff:08x}")
        try:
            _com_call(self._context, 47, None, ctypes.c_void_p, ctypes.c_void_p)(self._staging, tex)
            mapped = _D3D11_MAPPED_SUBRESOURCE()
            hr = _com_call(
                self._context, 14, ctypes.c_long,
                ctypes.c_void_p, wintypes.UINT, wintypes.UINT, wintypes.UINT,
                ctypes.POINTER(_D3D11_MAPPED_SUBRESOURCE),
            )(self._staging, 0, D3D11_MAP_READ, 0, ctypes.byref(mapped))
            if hr != 0:
                raise OSError(f"ID3D11DeviceContext::Map failed: 0x{hr & 0xffffffff:08x}")
            try:
                row_bytes = self.width * 4
                if mapped.RowPitch == row_bytes:
                    ctypes.memmove(self._clean.ctypes.data, mapped.pData, row_bytes * self.height)
                else:
                    src_base = mapped.pData
                    dst_base = self._clean.ctypes.data
                    pitch = mapped.RowPitch
                    for y in range(self.height):
                        ctypes.memmove(dst_base + y * row_bytes, src_base + y * pitch, row_bytes)
            finally:
                _com_call(self._context, 15, None, ctypes.c_void_p, wintypes.UINT)(self._staging, 0)
        finally:
            _release(tex)

    def acquire_frame(self, timeout_ms=16, force_return=False):
        """Return (av.VideoFrame BGRA, changed: bool), or (None, False) if unchanged & not forced.

        Raises PermissionError / OSError on DXGI_ERROR_ACCESS_LOST (lock screen / UAC / mode change).
        """
        if not self._dupl.value:
            raise OSError("DXGI duplication is closed.")
        info = _DXGI_OUTDUPL_FRAME_INFO()
        resource = ctypes.c_void_p()
        hr = _com_call(
            self._dupl, 8, ctypes.c_long,
            wintypes.UINT, ctypes.POINTER(_DXGI_OUTDUPL_FRAME_INFO), ctypes.POINTER(ctypes.c_void_p),
        )(int(timeout_ms), ctypes.byref(info), ctypes.byref(resource))
        u_hr = hr & 0xFFFFFFFF

        desktop_updated = False
        if hr == 0:
            try:
                if info.LastPresentTime != 0 or not self._has_desktop:
                    self._copy_surface_to_clean(resource)
                    self._has_desktop = True
                    desktop_updated = True
            finally:
                _release(resource)
                _com_call(self._dupl, 14, ctypes.c_long)()
        elif u_hr == DXGI_ERROR_WAIT_TIMEOUT:
            pass
        elif u_hr == DXGI_ERROR_ACCESS_LOST:
            raise PermissionError("DXGI desktop access lost (lock screen, UAC, or mode switch).")
        else:
            raise OSError(f"AcquireNextFrame failed: 0x{u_hr:08x}")

        if not self._has_desktop:
            return None, False

        cursor_state = self._cursor.current_state(self.left, self.top)
        cursor_moved = cursor_state != self._last_cursor_state
        if not desktop_updated and not cursor_moved and not force_return:
            return None, False

        if desktop_updated or self._last_cursor_rect is None:
            np.copyto(self._work, self._clean)
        else:
            # Cursor-only update: restore only the tiny old cursor patch (~0.02 ms!)
            x0, y0, x1, y1 = self._last_cursor_rect
            self._work[y0:y1, x0:x1] = self._clean[y0:y1, x0:x1]

        self._last_cursor_rect = self._cursor.paint_onto(self._work, self.left, self.top)
        self._last_cursor_state = cursor_state

        frame = av.VideoFrame(self.width, self.height, "bgra")
        if frame.planes[0].line_size == self.width * 4:
            frame.planes[0].update(memoryview(self._work))
        else:
            frame = av.VideoFrame.from_ndarray(self._work, format="bgra")
        return frame, True

    def close(self):
        _release(self._dupl)
        _release(self._staging)
        _release(self._context)
        _release(self._device)
        self._clean = None
        self._work = None
        self._has_desktop = False
