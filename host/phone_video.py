"""Bounded video upload on the existing authenticated HTTPS connection."""
import asyncio
import ctypes
import hashlib
import hmac
import os
import secrets
import shutil
import struct
import time
from datetime import datetime
from pathlib import Path

from aiohttp import web
import desktop_access
from phone_image import foreground, paste_if_requested, publish_clipboard

LIMIT = 2_000_000_000
RESERVE = 512 * 1024 * 1024


def video_extension(stream, size):
    # Inspect only bounded ISO-BMFF box headers. No codec, external tools or file names.
    budget = 4096

    def boxes(start, end):
        nonlocal budget
        while start < end:
            budget -= 1
            if budget < 0 or end - start < 8:
                raise ValueError
            stream.seek(start)
            n, typ = struct.unpack('>I4s', stream.read(8))
            off = start + 8
            if n == 1:
                n, = struct.unpack('>Q', stream.read(8))
                off += 8
            if n == 0:
                n = end - start
            if n < off-start or start+n > end:
                raise ValueError
            yield typ, off, start+n
            start += n

    brand = None
    movie = video = payload = False
    for tag, a, b in boxes(0, size):
        if brand is None:
            if tag != b'ftyp' or b-a < 8 or b-a > 4096:
                raise ValueError
            stream.seek(a)
            brand = stream.read(4)
            if brand not in (b'isom', b'mp41', b'mp42', b'avc1', b'qt  ', b'M4V ', b'dash',
                             b'iso2', b'iso3', b'iso4', b'iso5', b'iso6', b'iso7', b'iso8',
                             b'hvc1', b'hev1', b'MSNV', b'XAVC') and not brand.startswith(b'3gp'):
                raise ValueError
        elif tag == b'mdat' and b-a > 0:
            payload = True
        elif tag == b'moov':
            if movie:
                raise ValueError
            movie = True
            for track, c, d in boxes(a, b):
                if track != b'trak':
                    continue
                for media, e, f in boxes(c, d):
                    if media != b'mdia':
                        continue
                    for name, g, h in boxes(e, f):
                        if name == b'hdlr' and h-g >= 12:
                            stream.seek(g+8)
                            video |= stream.read(4) == b'vide'
    if not (video and payload and movie):
        raise ValueError
    return '.mov' if brand == b'qt  ' else '.3gp' if brand.startswith(b'3gp') else '.mp4'


def prepare(parent, size):
    folder = parent / 'Fold Desk'
    folder.mkdir(parents=True, exist_ok=True)
    if folder.is_junction() or folder.is_symlink() or folder.resolve().parent != parent.resolve():
        raise OSError
    if shutil.disk_usage(folder).free < size + RESERVE:
        raise web.HTTPInsufficientStorage()
    return folder / ('Phone-' + datetime.now().strftime('%Y%m%d-%H%M%S-') + secrets.token_hex(8) + '.partial')


def capture_target(action):
    if not desktop_access.unlocked():
        return None
    user = ctypes.WinDLL('user32')
    user.GetClipboardSequenceNumber.restype = ctypes.c_uint32
    return user.GetClipboardSequenceNumber(), foreground() if action == 'paste' else None


def file_drop(path):
    # CF_HDROP contains one locally generated, fully qualified file name, never media bytes.
    # DROPFILES (20 bytes, fWide=TRUE), UTF-16LE name, double NUL terminator.
    return struct.pack('<IiiII', 20, 0, 0, 0, 1) + (str(path.absolute())+'\0\0').encode('utf-16-le')


def deliver_video(session, action, target, final, elapsed):
    if (not target or not target[0] or not desktop_access.unlocked()
            or final.is_symlink() or not final.is_file() or final.parent.is_junction()):
        return 'unavailable'
    before, window = target
    seq = publish_clipboard(15, file_drop(final), 'FoldDesk.Video.Transfer', expected=before,
                            extra=('Preferred DropEffect', struct.pack('<I', 1)))
    if not seq:
        return 'unavailable'
    # Never send a delayed Ctrl+V for a long transfer. The user can still paste the file.
    if elapsed > 40 or action != 'paste' or not desktop_access.unlocked():
        return 'copied'
    return paste_if_requested(session, action, window, seq)['state']


class PhoneVideos:
    def __init__(self, service, parent=None, capture=capture_target, output=deliver_video):
        self.service = service
        self.capture = capture
        self.output = output
        self.parent = parent or (Path.home() / 'Videos')
        self.busy = False
        self.last = -10.

    async def upload(self, request):
        session = self.service.images.check(request)
        actions = request.headers.getall('X-FoldDesk-Video-Action', ['save'])
        if len(actions) != 1 or actions[0] not in ('save', 'copy', 'paste'):
            raise web.HTTPBadRequest()
        action = actions[0]
        if (request.content_type != 'application/octet-stream'
                or not 128 <= (request.content_length or 0) - 32 <= LIMIT
                or request.headers.get('X-FoldDesk-Video') != 'sha256-v1'):
            raise web.HTTPBadRequest()
        if self.busy or time.monotonic()-self.last < 1:
            raise web.HTTPTooManyRequests()
        self.last = time.monotonic()
        self.busy = True
        size = request.content_length - 32
        tmp = None
        body = request.content
        digest = hashlib.sha256()
        try:
            target = None
            if action != 'save':
                try:
                    target = self.capture(action)
                except OSError:
                    pass
            path = await asyncio.to_thread(prepare, self.parent, size)
            self.service.images.check(request, session)
            async with asyncio.timeout(3600):
                with path.open('xb+') as out:
                    tmp = path
                    left = size
                    while left:
                        self.service.images.check(request, session)
                        chunk = await asyncio.wait_for(body.read(min(left, 256*1024)), 25)
                        if not chunk:
                            raise ValueError
                        if out.write(chunk) != len(chunk):
                            raise OSError
                        digest.update(chunk)
                        left -= len(chunk)
                        if (size-left) % (32*1024*1024) < len(chunk):
                            if shutil.disk_usage(path.parent).free < RESERVE:
                                raise web.HTTPInsufficientStorage()
                    checksum = await asyncio.wait_for(body.readexactly(32), 25)
                    if not hmac.compare_digest(digest.digest(), checksum):
                        raise ValueError
                    out.flush()
                    extension = video_extension(out, size)
                    await asyncio.to_thread(os.fsync, out.fileno())
                self.service.images.check(request, session)
                if request.transport is None or request.transport.is_closing():
                    raise web.HTTPConflict()
                final = tmp.with_suffix(extension)
                if final.exists():
                    raise web.HTTPConflict()
                tmp.rename(final)  # Windows rename never replaces an existing file
                tmp = None
                result = {'state':'saved', 'name':final.name, 'bytes':size, 'sha256':digest.hexdigest()}
                if action != 'save':
                    result['clipboard'] = 'unavailable'
                    if target and request.transport is not None and not request.transport.is_closing():
                        self.service.images.check(request, session)
                        try:
                            result['clipboard'] = self.output(session, action, target, final,
                                                              time.monotonic()-self.last)
                        except (OSError, ValueError):
                            pass  # The verified file still exists even if the clipboard is busy.
                return web.json_response(result)
        except (ValueError, TimeoutError, asyncio.IncompleteReadError, struct.error):
            raise web.HTTPBadRequest()
        except OSError:
            raise web.HTTPServiceUnavailable()
        finally:
            self.busy = False
            if tmp:
                tmp.unlink(missing_ok=True)
