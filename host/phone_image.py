"""One user-selected image over an authenticated HTTPS or WebRTC connection."""
import asyncio
import ctypes
import hashlib
import hmac
import json
import re
import secrets
import struct
import time
import zlib
from datetime import datetime
from pathlib import Path

from aiohttp import web
import desktop_access

MAX_PIXELS = 8_000_000
MAX_BYTES = 25 * 1024 * 1024


def decode_rgb(payload, n):
    # The wire carries only RGB triplets in row-major order, compressed with
    # zlib. No filenames, EXIF, image parser or arbitrary file objects on PC.
    try:
        z = zlib.decompressobj()
        rgb = z.decompress(payload, n+1)
        if len(rgb) != n or not z.eof or z.unused_data or z.unconsumed_tail:
            raise ValueError('pixels')
        return rgb
    except zlib.error as exc:
        raise ValueError('compressed data') from exc


def png_chunk(tag, data):
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(data, zlib.crc32(tag)))


def prepare_image(data, meta):
    w, h = meta['width'], meta['height']
    if not hmac.compare_digest(hashlib.sha256(data).hexdigest(), meta['digest']):
        raise ValueError('digest')
    rgb = decode_rgb(data, w*h*3)
    row = w*3
    header = struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)
    pixels = b''.join(b'\x00'+rgb[i:i+row] for i in range(0, len(rgb), row))
    png = (b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', header)
           + png_chunk(b'IDAT', zlib.compress(pixels, 2)) + png_chunk(b'IEND', b''))
    if meta['action'] == 'save':
        return png, None
    import numpy as np
    stride = (row+3) & ~3
    scan = np.frombuffer(rgb, dtype=np.uint8).reshape(h, w, 3)
    dib = np.zeros((h, stride), dtype=np.uint8)
    dib[:, :row].reshape(h,w,3)[:] = scan[::-1,:,::-1]
    info = struct.pack('<IiiHHIIiiII', 40, w, h, 1, 24, 0, h*stride, 0, 0, 0, 0)
    return png, info + dib.tobytes()


def save_picture(png, parent=None):
    parent = Path.home() / 'Pictures' if parent is None else parent
    folder = parent / 'Fold Desk'
    folder.mkdir(parents=True, exist_ok=True)
    if folder.is_symlink() or folder.is_junction() or folder.resolve().parent != parent.resolve():
        raise OSError('not a private image directory')
    # Never accept a destination or name from the other device.
    name = datetime.now().strftime('FoldDesk-%Y%m%d-%H%M%S-') + secrets.token_hex(4) + '.png'
    dest = folder / name
    with dest.open('xb') as f:
        try:
            f.write(png)
            f.flush()
        except OSError:
            f.close()
            dest.unlink(missing_ok=True)
            raise
    return name


def foreground():
    u = ctypes.WinDLL('user32', use_last_error=True)
    u.GetForegroundWindow.restype = ctypes.c_void_p
    return u.GetForegroundWindow()


def clipboard(dib, png):
    return publish_clipboard(8, dib, 'FoldDesk.Image.Transfer', extra=('PNG', png))


def publish_clipboard(primary, payload, marker_name, *, extra=None, expected=None):
    # Use an unshown owner window. Ownership of each successful allocation
    # passes to Windows, even after the temporary window is destroyed.
    from ctypes import wintypes as w
    u = ctypes.WinDLL('user32', use_last_error=True)
    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.GlobalAlloc.argtypes, k.GlobalAlloc.restype = [w.UINT, ctypes.c_size_t], w.HANDLE
    k.GlobalLock.argtypes, k.GlobalLock.restype = [w.HANDLE], ctypes.c_void_p
    k.GlobalFree.argtypes, k.GlobalFree.restype = [w.HANDLE], w.HANDLE
    k.GlobalUnlock.argtypes = [w.HANDLE]
    u.CreateWindowExW.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD,
        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.HWND, w.HMENU, w.HINSTANCE, ctypes.c_void_p]
    u.CreateWindowExW.restype = w.HWND
    u.OpenClipboard.argtypes = u.DestroyWindow.argtypes = [w.HWND]
    u.SetClipboardData.argtypes, u.SetClipboardData.restype = [w.UINT,w.HANDLE], w.HANDLE
    u.RegisterClipboardFormatW.argtypes = [w.LPCWSTR]
    u.GetClipboardSequenceNumber.restype = w.DWORD
    owner = u.CreateWindowExW(0, 'STATIC', 'Fold Desk', 0, 0,0,0,0, w.HWND(-3), None,None,None)
    if not owner:
        raise OSError('clipboard window')
    handles = {}
    marker = secrets.token_bytes(16)
    private = u.RegisterClipboardFormatW(marker_name)
    try:
        formats = [(primary, payload)]
        if extra:
            formats.append((u.RegisterClipboardFormatW(extra[0]), extra[1]))
        formats.append((private, marker))
        for fmt, data in formats:
            if not fmt:
                continue
            handle = k.GlobalAlloc(2, len(data))
            if not handle:
                raise OSError('clipboard memory')
            handles[fmt] = handle
            ptr = k.GlobalLock(handle)
            if not ptr:
                raise OSError('clipboard memory')
            try:
                ctypes.memmove(ptr, data, len(data))
            finally:
                k.GlobalUnlock(handle)
        if not u.OpenClipboard(owner):
            raise OSError('clipboard busy')
        try:
            # Compare under the clipboard lock. A large upload must not erase a newer copy.
            if expected is not None and (not expected or expected != u.GetClipboardSequenceNumber()):
                raise OSError('clipboard changed')
            if not u.EmptyClipboard():
                raise OSError('clipboard busy')
            for fmt in list(handles):
                if u.SetClipboardData(fmt, handles[fmt]):
                    del handles[fmt]
                elif fmt == primary:
                    raise OSError('clipboard denied')
        finally:
            u.CloseClipboard()
    finally:
        for handle in handles.values():
            k.GlobalFree(handle)
        u.DestroyWindow(owner)
    # Windows can synthesize bitmap formats while closing the clipboard, which
    # increments its sequence. Check our random ownership marker after closing.
    if not private or not u.OpenClipboard(None):
        return 0
    try:
        u.GetClipboardData.argtypes, u.GetClipboardData.restype = [w.UINT],w.HANDLE
        k.GlobalSize.argtypes, k.GlobalSize.restype = [w.HANDLE],ctypes.c_size_t
        handle = u.GetClipboardData(private)
        if not handle or k.GlobalSize(handle) < len(marker):
            return 0
        ptr = k.GlobalLock(handle)
        if not ptr:
            return 0
        try:
            if not hmac.compare_digest(ctypes.string_at(ptr,len(marker)),marker):
                return 0
        finally:
            k.GlobalUnlock(handle)
        return u.GetClipboardSequenceNumber()
    finally:
        u.CloseClipboard()


def deliver(session, action, target, png, dib):
    if not desktop_access.unlocked():
        raise web.HTTPForbidden()
    if action == 'save':
        return {'state':'saved', 'name':save_picture(png)}
    return paste_if_requested(session, action, target, clipboard(dib, png))


def paste_if_requested(session, action, target, seq):
    if action == 'paste' and target and seq and not session._input.held:
        u = ctypes.WinDLL('user32')
        u.GetClipboardSequenceNumber.restype = ctypes.c_ulong
        try:
            if (foreground() == target and seq == u.GetClipboardSequenceNumber()
                    and not any(u.GetAsyncKeyState(k)&0x8000 for k in (16,17,18,86,91,92))):
                session._input.handle({'type':'keys','keys':['ControlLeft','KeyV']})
                return {'state':'pasteRequested'}
        except (OSError,ValueError):
            pass
    return {'state':'copied'}


def validate_meta(m):
    if not isinstance(m,dict) or set(m) != {'width','height','bytes','digest','action'}:
        raise ValueError('图片信息无效')
    w,h,n = m['width'],m['height'],m['bytes']
    if (not all(type(v) is int for v in (w,h,n)) or not 1<=w<=4096 or not 1<=h<=4096
            or w*h>MAX_PIXELS or not 1<=n<=MAX_BYTES
            or m['action'] not in ('copy','save','paste')
            or not isinstance(m['digest'],str) or not re.fullmatch('[a-f0-9]{64}',m['digest'])):
        raise ValueError('图片格式或大小不符合要求')


class PhoneImages:
    def __init__(self, service, output=deliver, focus=foreground):
        self.service = service
        self.output = output
        self.focus = focus
        self.ticket = None
        self.busy = False
        self.last = -10.

    def check(self, request, required=None):
        self.service.require_phone(request)
        session = self.service.session
        if (not session or session.phase != 'connected' or session.closed.is_set()
                or getattr(getattr(session, 'standby', None), 'paused', False)
                or (required is not None and required is not session)):
            raise web.HTTPConflict()
        if request.headers.get('Content-Encoding'):
            raise web.HTTPUnsupportedMediaType()
        return session

    async def start(self, request):
        session = self.check(request)
        if request.content_type != 'application/json' or not 0 < (request.content_length or 0) < 1024:
            raise web.HTTPBadRequest()
        try:
            async with asyncio.timeout(5):
                m = json.loads((await request.read()).decode('utf-8'))
            validate_meta(m)
        except (TypeError,ValueError,TimeoutError,RecursionError):
            raise web.HTTPBadRequest()
        self.check(request,session)
        if self.busy or time.monotonic()-self.last < .8:
            raise web.HTTPTooManyRequests()
        self.last = time.monotonic()
        token = secrets.token_urlsafe(24)
        self.ticket = (token, self.last+40, session, m, self.focus() if m['action']=='paste' else None)
        return web.json_response({'ticket':token})

    async def upload(self, request):
        session = self.check(request)
        t = self.ticket
        supplied = request.headers.get('X-FoldDesk-Image','')
        if (self.busy or not t or session is not t[2] or time.monotonic()>t[1]
                or not supplied.isascii() or not hmac.compare_digest(t[0],supplied)):
            raise web.HTTPConflict()
        self.ticket = None
        meta = t[3]
        if request.content_type != 'application/octet-stream' or request.content_length != meta['bytes']:
            raise web.HTTPBadRequest()
        self.busy = True
        try:
            async with asyncio.timeout(32):
                data = bytearray()
                async for chunk in request.content.iter_chunked(65536):
                    if len(data)+len(chunk)>meta['bytes']:
                        raise ValueError
                    data.extend(chunk)
                if len(data)!=meta['bytes']:
                    raise ValueError
                self.check(request,session)
                png, dib = await asyncio.to_thread(prepare_image,data,meta)
            self.check(request,session)
            if request.transport is None or request.transport.is_closing() or time.monotonic()>t[1]:
                raise web.HTTPConflict()
            return web.json_response(self.output(session,meta['action'],t[4],png,dib))
        except (ValueError, TimeoutError):
            raise web.HTTPBadRequest()
        except OSError:
            raise web.HTTPServiceUnavailable()
        finally:
            self.busy = False


class ChannelImage:
    """One bounded picture on the already authenticated, ordered control channel.
    A decoded image has no effects until an explicit foreground commit.
    """
    def __init__(self, session, output=deliver, focus=foreground):
        self.session, self.output, self.focus = session, output, focus
        self.current = self.deadline = self.job = None
        self.last = -10.
        self.serial = 0

    def reply(self, ident, op, **data):
        self.session._send(dict(type='imageAck', id=ident, op=op, **data))

    def cancel(self, error=None):
        active, self.current = self.current, None
        if self.deadline:
            self.deadline.cancel()
            self.deadline = None
        if active and error and not self.session.standby.paused:
            self.reply(active['id'], 'error', message=error)

    def live(self):
        return self.session.phase == 'connected' and not self.session.standby.paused

    def command(self, msg):
        ident, op = msg.get('id'), msg.get('op')
        if type(ident) is not int or not 0 < ident <= 2147483647:
            raise ValueError('传图编号无效')
        if op == 'start':
            meta = msg.get('meta')
            validate_meta(meta)
            if (not self.live() or self.current or self.job or ident <= self.serial
                    or time.monotonic()-self.last < .8):
                self.reply(ident,'error',message='有图片正在处理，请稍后再试')
                return
            self.serial, self.last = ident, time.monotonic()
            self.current = dict(id=ident, meta=meta, data=bytearray(), phase='upload',
                                target=self.focus() if meta['action']=='paste' else None)
            self.deadline = asyncio.get_running_loop().call_later(180, self.cancel, '传图已超时')
            self.reply(ident, 'start')
            return
        cur = self.current
        if not cur or cur['id'] != ident:
            return
        if op == 'cancel' or not self.live():
            self.cancel()
        elif op == 'end' and cur['phase']=='upload' and len(cur['data'])==cur['meta']['bytes']:
            cur['phase']='decoding'
            self.job = asyncio.create_task(self.decode(cur))
        elif op == 'commit' and cur['phase']=='ready':
            self.cancel()
            try:
                result=self.output(self.session,cur['meta']['action'],cur['target'],*cur['pixels'])
                self.reply(ident,'done',result=result)
            except (OSError,ValueError,web.HTTPException):
                self.reply(ident,'error',message='电脑未能处理图片，请检查当前桌面和剪贴板')
        else:
            self.cancel('传图顺序已变化，请重新发送')

    def chunk(self, data):
        cur=self.current
        if not cur:
            return
        if (cur['phase']!='upload' or not 0 < len(data) <= 16384 or
                len(cur['data'])+len(data)>cur['meta']['bytes']):
            self.cancel('图片大小与预期不一致')
            return
        cur['data'].extend(data)
        size=len(cur['data'])
        if size%49152==0 or size==cur['meta']['bytes']:
            self.reply(cur['id'],'progress',received=size)

    async def decode(self, cur):
        try:
            pixels=await asyncio.to_thread(prepare_image,cur.pop('data'),cur['meta'])
            if self.current is not cur:
                return
            if not self.live():
                self.cancel()
                return
            cur.update(phase='ready',pixels=pixels)
            self.reply(cur['id'],'ready')
        except (ValueError,OSError,MemoryError):
            if self.current is cur:
                self.cancel('图片校验失败，请重新选择')
        finally:
            self.job=None
