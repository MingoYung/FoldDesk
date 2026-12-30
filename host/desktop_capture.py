"""Draw the interactive Windows cursor into MSS's captured GDI surface."""
import ctypes
from ctypes import wintypes

from mss.windows import MSS


class _CursorInfo(ctypes.Structure):
    _fields_ = [
        ('size', wintypes.DWORD), ('flags', wintypes.DWORD),
        ('handle', wintypes.HANDLE), ('position', wintypes.POINT),
    ]


class _IconInfo(ctypes.Structure):
    _fields_ = [
        ('icon', wintypes.BOOL), ('x_hotspot', wintypes.DWORD),
        ('y_hotspot', wintypes.DWORD), ('mask', wintypes.HBITMAP),
        ('color', wintypes.HBITMAP),
    ]


class _Bitmap(ctypes.Structure):
    _fields_ = [
        ('kind', wintypes.LONG), ('width', wintypes.LONG), ('height', wintypes.LONG),
        ('stride', wintypes.LONG), ('planes', wintypes.WORD), ('bits', wintypes.WORD),
        ('pixels', ctypes.c_void_p),
    ]


class WindowsDesktopCapture(MSS):
    def __init__(self):
        super().__init__()
        self._cursor_info = self.user32.GetCursorInfo
        self._cursor_info.argtypes = (ctypes.POINTER(_CursorInfo),)
        self._cursor_info.restype = wintypes.BOOL
        self._cursor_position = self.user32.GetCursorPos
        self._cursor_position.argtypes = (ctypes.POINTER(wintypes.POINT),)
        self._cursor_position.restype = wintypes.BOOL
        self._icon_info = self.user32.GetIconInfo
        self._icon_info.argtypes = (wintypes.HANDLE, ctypes.POINTER(_IconInfo))
        self._icon_info.restype = wintypes.BOOL
        self._draw_icon = self.user32.DrawIconEx
        self._draw_icon.argtypes = (wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.HANDLE,
                                  ctypes.c_int, ctypes.c_int, wintypes.UINT, wintypes.HBRUSH, wintypes.UINT)
        self._draw_icon.restype = wintypes.BOOL
        self._bitmap_info = self.gdi32.GetObjectW
        self._bitmap_info.argtypes = (wintypes.HGDIOBJ, ctypes.c_int, ctypes.c_void_p)
        self._bitmap_info.restype = ctypes.c_int
        self._bitmap_bits = self.gdi32.GetBitmapBits
        self._bitmap_bits.argtypes = (wintypes.HBITMAP, wintypes.LONG, ctypes.c_void_p)
        self._bitmap_bits.restype = wintypes.LONG
        self._stock_object = self.gdi32.GetStockObject
        self._stock_object.argtypes = (ctypes.c_int,)
        self._stock_object.restype = wintypes.HGDIOBJ
        self._polygon = self.gdi32.Polygon
        self._polygon.argtypes = (wintypes.HDC, ctypes.POINTER(wintypes.POINT), ctypes.c_int)
        self._polygon.restype = wintypes.BOOL
        self._pointer_pen = self._stock_object(7)     # BLACK_PEN
        self._pointer_brush = self._stock_object(0)   # WHITE_BRUSH
        self._last_cursor = None
        self._has_visible_icon = False
        self._hotspot = 0, 0
        # MSS 10 draws no cursor on Windows. Its instance-local GDI call copies
        # to a memory DC immediately before GetDIBits reads the captured pixels.
        self._copy_pixels = self.gdi32.BitBlt
        self.gdi32.BitBlt = self._copy_with_cursor

    def close(self):
        self.gdi32.BitBlt = self._copy_pixels
        super().close()

    def _copy_with_cursor(self, target, x, y, width, height, source, left, top, flags):
        copied = self._copy_pixels(target, x, y, width, height, source, left, top, flags)
        if copied:
            self._paint_cursor(target, x, y, width, height, left, top)
        return copied

    def _paint_cursor(self, target, x, y, width, height, left, top):
        cursor = _CursorInfo(size=ctypes.sizeof(_CursorInfo))
        handle = None
        if self._cursor_info(ctypes.byref(cursor)) and cursor.flags == 1:
            handle = cursor.handle
        elif not self._cursor_position(ctypes.byref(cursor.position)):
            return
        cx, cy = cursor.position.x - left, cursor.position.y - top
        if not (0 <= cx < width and 0 <= cy < height):
            return
        if handle and handle != self._last_cursor:
            self._remember_icon(handle)
        hx, hy = self._hotspot
        if handle and self._has_visible_icon and self._draw_icon(
                target, x + cx - hx, y + cy - hy, handle, 0, 0, 0, None, 3):
            return
        self._draw_pointer(target, x + cx, y + cy)

    def _remember_icon(self, handle):
        self._last_cursor = handle
        self._has_visible_icon = False
        icon = _IconInfo()
        if not self._icon_info(handle, ctypes.byref(icon)):
            return
        try:
            self._hotspot = icon.x_hotspot, icon.y_hotspot
            self._has_visible_icon = bool(icon.color or not self._transparent_mask(icon.mask))
        finally:
            for bitmap in (icon.mask, icon.color):
                if bitmap:
                    self.gdi32.DeleteObject(bitmap)

    def _transparent_mask(self, mask):
        bitmap = _Bitmap()
        if not mask or not self._bitmap_info(mask, ctypes.sizeof(bitmap), ctypes.byref(bitmap)):
            return True
        length = bitmap.stride * bitmap.height
        if bitmap.bits != 1 or not 2 <= length <= 65536:
            return False
        pixels = ctypes.create_string_buffer(length)
        if self._bitmap_bits(mask, length, pixels) != length:
            return False
        # Monochrome Windows cursors use AND then XOR masks. Some remote
        # desktops install fully transparent cursors (all ones, then zeros).
        half = length // 2
        return pixels.raw == b'\xff' * half + b'\0' * half

    def _draw_pointer(self, target, x, y):
        shape = ((0,0),(0,22),(6,17),(11,25),(15,23),(10,15),(20,15))
        points = (wintypes.POINT * len(shape))(*(wintypes.POINT(x+dx, y+dy) for dx, dy in shape))
        old_pen = self.gdi32.SelectObject(target, self._pointer_pen)
        old_brush = self.gdi32.SelectObject(target, self._pointer_brush)
        try:
            self._polygon(target, points, len(points))
        finally:
            self.gdi32.SelectObject(target, old_brush)
            self.gdi32.SelectObject(target, old_pen)
