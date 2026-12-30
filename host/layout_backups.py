"""Named, inert layout data for the interactive Windows account."""
import asyncio
import json
import math
import os
import re
import tempfile
from pathlib import Path

from aiohttp import web
from direct_identity import protect
from direct_input import VKEY

ACTIONS = {'MouseLeft', 'MouseRight', 'MouseWheel', 'MouseMove', 'VirtualKeyboard', 'PhoneImage', 'DesktopRecord'}
LIMIT = 32
MAX_DOC = 48000


def require(ok):
    if not ok:
        raise ValueError('Invalid layout')


def scalar(v, lo=0, hi=1):
    return type(v) in (int, float) and lo <= v <= hi and math.isfinite(v)


def point(p):
    return p is None or (type(p) is dict and set(p) == {'x','y'} and all(scalar(n) for n in p.values()))


def label(s):
    return (isinstance(s, str) and s == s.strip() and 0 < len(s.encode('utf-16-le')) <= 48
            and not re.search(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', s))


def valid_id(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{32}', value)


def validate(doc):
    require(type(doc) is dict and set(doc) == {'version','id','name','time','keys','portrait','landscape','dock'})
    require(type(doc['version']) is int and doc['version'] == 1 and valid_id(doc['id']))
    require(label(doc['name']) and type(doc['time']) is int and 0 < doc['time'] < 10**13)
    require(all(point(doc[p]) for p in ('portrait','landscape','dock')))
    require(type(doc['keys']) is list and len(doc['keys']) <= 80)
    for item in doc['keys']:
        require(type(item) is dict and set(item) <= {'label','keys','size','position','opacity'})
        require(label(item.get('label')) and point(item.get('position')))
        require(scalar(item.get('size', 50),24,180) and scalar(item.get('opacity',1)))
        chord = item.get('keys')
        require(type(chord) is list and 1 <= len(chord) <= 4 and all(type(k) is str for k in chord))
        require(len(set(chord)) == len(chord))
        require((len(chord) == 1 and chord[0] in ACTIONS) or all(k in VKEY for k in chord))
    require(len(json.dumps(doc, ensure_ascii=False).encode('utf-8')) <= MAX_DOC)
    return doc


class LayoutBackups:
    def __init__(self, service):
        self.service = service
        self.lock = asyncio.Lock()

    @property
    def path(self):
        return Path(self.service.identity.folder) / 'layouts-v1.dpapi'

    def read(self):
        try:
            with self.path.open('rb') as stream:
                data = stream.read(2_000_001)
        except FileNotFoundError:
            return []
        require(len(data) <= 2_000_000)
        rows = json.loads(protect(data, decrypt=True))
        require(type(rows) is list and len(rows) <= LIMIT)
        return [validate(row) for row in rows]

    def stage(self, rows):
        data = protect(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))
        with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as stream:
            name = Path(stream.name)
            try:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            except BaseException:
                stream.close()
                name.unlink(missing_ok=True)
                raise
        return name

    def check(self, request, original=None):
        self.service.require_phone(request)
        active = self.service.session
        if (not active or active.phase != 'connected' or active.closed.is_set()
                or getattr(getattr(active, 'standby', None), 'paused', False)
                or (original is not None and active is not original)):
            raise web.HTTPConflict()
        return active

    async def handle(self, request):
        active = self.check(request)
        if request.content_type != 'application/json' or request.headers.get('Content-Encoding'):
            raise web.HTTPUnsupportedMediaType()
        if not request.content_length or request.content_length > 65536:
            raise web.HTTPBadRequest()
        try:
            async with asyncio.timeout(8):
                msg = json.loads(await request.read())
            require(type(msg) is dict)
            op = msg.get('op')
            require(op in ('list','put','get','delete'))
            if op == 'put':
                require(set(msg) == {'op','doc'})
                doc = validate(msg['doc'])
            elif op != 'list':
                require(set(msg) == {'op','id'} and valid_id(msg['id']))
            else:
                require(len(msg) == 1)
        except (ValueError, TypeError, RecursionError, TimeoutError):
            raise web.HTTPBadRequest()
        if self.lock.locked():
            raise web.HTTPTooManyRequests()
        async with self.lock:
            try:
                rows = await asyncio.to_thread(self.read)
                self.check(request, active)
                if op == 'list':
                    return web.json_response({'items': [dict(id=r['id'], name=r['name'], time=r['time'],
                                              count=len(r['keys'])) for r in rows]})
                if op == 'put':
                    same = next((r for r in rows if r['id'] == doc['id']), None)
                    if same:
                        if same != doc:
                            raise web.HTTPConflict()
                        return web.json_response({'saved': doc['id']})
                    if len(rows) >= LIMIT:
                        raise web.HTTPInsufficientStorage()
                    rows.insert(0, doc)
                    result = {'saved':doc['id']}
                else:
                    item = next((r for r in rows if r['id'] == msg['id']), None)
                    if not item:
                        raise web.HTTPGone()
                    if op == 'get':
                        return web.json_response({'doc':item})
                    rows.remove(item)
                    result = {'deleted':item['id']}
                staged = await asyncio.to_thread(self.stage, rows)
                try:
                    self.check(request, active)
                    os.replace(staged, self.path)
                finally:
                    staged.unlink(missing_ok=True)
                return web.json_response(result)
            except (OSError, ValueError, RecursionError):
                # A damaged or inaccessible archive must never be replaced by an empty one.
                raise web.HTTPServiceUnavailable()

