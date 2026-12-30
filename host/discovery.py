"""PeerServer rendezvous for one previously paired phone. Media remains on its authenticated UDP session."""
import asyncio
import base64
import hmac
import json
import re
import secrets
import time

import aiohttp
from aiohttp import web
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from direct_media import PUBLIC_STUN_HOST
from notice_lane import NoticeLane


SIGNAL_HOST = '0.peerjs.com'
SIGNAL_PORT = 443
SIGNAL = f'wss://{SIGNAL_HOST}/peerjs'
# Send only a STUN Binding request to the provider's ICE service. No TURN allocation or credentials.
STUN = f'stun:{PUBLIC_STUN_HOST}:3478'
LIMIT = 160 * 1024
PHONE_ID = re.compile(r'fdp-[0-9a-f]{32}\Z')
NOTICE_ID = re.compile(r'fdn-[0-9a-f]{32}\Z')
CALL_ID = re.compile(r'fdc-[0-9a-f]{32}\Z')
PROOF = 'a=x-fold-desk-auth:'
BUSY_SDP = ('v=0\r\no=- 0 0 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\n'
            'm=application 0 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\n')


def public_sdp(raw):
    """Standards-compatible pre-candidate SDP. Private candidates and stream identifiers are in the authenticated field."""
    result = []
    for line in raw.splitlines():
        if line.startswith(('a=candidate:', 'a=end-of-candidates', 'a=remote-candidates:', 'a=ssrc:', 'a=ssrc-group:',
                            'a=msid:', 'a=msid-semantic:', 'a=rtcp:', PROOF)):
            continue
        if line.startswith('o='):
            fields = line.split()
            if len(fields) == 6:
                line = f'o=- {fields[1]} {fields[2]} IN IP4 0.0.0.0'
        elif line.startswith('c='):
            line = 'c=IN IP4 0.0.0.0'
        elif line.startswith('m='):
            fields = line.split()
            if len(fields) >= 4 and fields[1] != '0':
                fields[1] = '9'
                line = ' '.join(fields)
        if line:
            result.append(line)
    return '\r\n'.join(result) + '\r\n'


def attach_sdp(raw, box):
    description = public_sdp(raw)
    boundary = description.find('\r\nm=')
    if boundary < 0:
        raise ValueError('Missing media')
    first_media = boundary + 2
    return description[:first_media] + PROOF + box + '\r\n' + description[first_media:]


class PairChannel:
    def __init__(self, token_hash, fingerprint):
        # RFC 5869 HKDF-SHA-256. Each label expands to a single 32-byte block.
        prk = hmac.digest(bytes.fromhex(fingerprint), bytes.fromhex(token_hash), 'sha256')
        def key(label):
            return hmac.digest(prk, b'Fold Desk rendezvous v2/' + label + b'\x01', 'sha256')
        self.host = 'fdh-' + key(b'address')[:24].hex()
        self.phone_key = AESGCM(key(b'phone to host'))
        self.host_key = AESGCM(key(b'host to phone'))

    def context(self, phone, call, step):
        return ('FD2|' + self.host + '|' + phone + '|' + call + '|' + step).encode('ascii')

    def open(self, phone, call, step, sealed):
        if not isinstance(sealed, str) or not 40 <= len(sealed) < LIMIT:
            raise ValueError('Invalid envelope')
        raw = base64.b64decode(sealed, validate=True)
        data = self.phone_key.decrypt(raw[:12], raw[12:], self.context(phone, call, step))
        message = json.loads(data)
        if not isinstance(message, dict):
            raise ValueError('Invalid object')
        return message

    def reply(self, phone, call, step, message):
        nonce = secrets.token_bytes(12)
        raw = json.dumps(message, ensure_ascii=True, separators=(',', ':')).encode('utf-8')
        wire = nonce + self.host_key.encrypt(nonce, raw, self.context(phone, call, step))
        box = base64.b64encode(wire).decode('ascii')
        return {'type': 'ANSWER', 'dst': phone, 'payload': {'type': 'media', 'connectionId': call,
                'sdp': {'type': 'answer', 'sdp': attach_sdp(message['sdp'], box)}}}


class Discovery:
    def __init__(self, service, address, make_session):
        self.service = service
        self.address = address
        self.make_session = make_session
        self.pair = service.identity.data['phone']
        self.channel = PairChannel(self.pair, service.identity.fingerprint)
        self.status = 'connecting'
        self.owned_session = None
        self._stopped = False
        self.task = None
        self.lane = NoticeLane(self)

    def current(self):
        return not self._stopped and bool(self.pair) and self.service.identity.data['phone'] == self.pair

    async def message(self, packet):
        if not self.current() or not isinstance(packet, dict) or packet.get('type') != 'OFFER':
            return
        phone = packet.get('src')
        payload = packet.get('payload')
        if not isinstance(phone, str) or not PHONE_ID.fullmatch(phone) or not isinstance(payload, dict):
            return
        call = payload.get('connectionId')
        description = payload.get('sdp')
        if (not isinstance(call, str) or not (CALL_ID.fullmatch(call) or NOTICE_ID.fullmatch(call)) or payload.get('type') != 'media'
                or not isinstance(description, dict) or description.get('type') != 'offer'):
            return
        outer = description.get('sdp')
        if not isinstance(outer, str) or len(outer) >= LIMIT:
            return
        fields = [l[len(PROOF):] for l in outer.splitlines() if l.startswith(PROOF)]
        if len(fields) != 1:
            return
        try:
            message = self.channel.open(phone, call, 'offer', fields[0])
        except (InvalidTag, ValueError, TypeError, RecursionError):
            return
        if NOTICE_ID.fullmatch(call):
            if message.get("sdp") != BUSY_SDP or public_sdp(outer) != public_sdp(BUSY_SDP):
                return
            try:
                answer = await self.lane.response(phone, call, message)
            except (ValueError, TypeError, web.HTTPException):
                return
            if answer:
                return self.channel.reply(phone, call, 'answer', dict(answer,sdp=BUSY_SDP))
            return
        if not isinstance(message.get('token'), str) or not self.service.identity.authorize(message['token']):
            return
        seq, issued, raw = message.get('seq'), message.get('issued'), message.get('sdp')
        previous = self.service.identity.data.get('discoveryCounter', 0)
        if (type(seq) != int or not previous < seq < 2**53 or type(issued) != int or abs(time.time()-issued) > 120
                or not isinstance(raw,str) or not raw.startswith('v=0') or len(raw)>100000
                or public_sdp(outer) != public_sdp(raw)):
            return
        try:
            # Persist before any media is allocated. A previously consumed invitation stays consumed across restarts.
            self.service.identity.update('discoveryCounter',seq)
            answer = await self.service.negotiate(message, self.make_session)
        except web.HTTPConflict as busy:
            # Only the already authenticated phone sees this reply. A
            # retry consumes a fresh encrypted invitation and counter.
            retry = int(busy.headers.get('Retry-After', '0'))
            return self.channel.reply(phone, call, 'answer',
                                      {'seq': seq, 'busy': True, 'retryAfter': retry, 'sdp': BUSY_SDP})
        except (OSError,web.HTTPException):
            return
        self.owned_session = (phone, call, answer['id'])
        if not self.current():
            return
        return self.channel.reply(phone, call, 'answer', {'seq': seq, 'id': answer['id'],
                                  'type': 'answer', 'sdp': answer['sdp']})

    async def connected(self, ws, check=None):
        async with asyncio.timeout(8):
            opened = await ws.receive_json()
        if not isinstance(opened, dict) or opened.get('type') != 'OPEN':
            raise OSError('Rendezvous unavailable')
        if not self.current():
            return
        if check:
            check()
        opened_at = time.monotonic()
        self.status = 'ready'
        # A phone has only one outstanding call. Keep at most one further offer.
        offers = asyncio.Queue(maxsize=1)
        notices = asyncio.Queue(maxsize=2)
        self.lane = NoticeLane(self)
        writes = asyncio.Lock()
        handed = self.owned_session

        async def dispatch(queue, media):
            nonlocal handed
            while self.current() and self.status == 'ready':
                packet = await queue.get()
                if not self.current() or self.status != 'ready':
                    return
                if check:
                    check()
                reply = await self.message(packet)
                if reply:
                    async with writes:
                        if not self.current() or self.status != 'ready':
                            return
                        # A failed send can have reached the phone. Never replay it.
                        if check:
                            check()
                        if media:
                            handed = self.owned_session
                        await ws.send_json(reply)

        tasks = [asyncio.create_task(self._listen(ws, offers, writes, check, notices)),
                 asyncio.create_task(dispatch(offers, True)),
                 # One poll may still be waiting on an obsolete network. Allow a
                 # new authenticated hello to retire it without waiting 16 seconds.
                 asyncio.create_task(dispatch(notices, False)),
                 asyncio.create_task(dispatch(notices, False))]
        from fold40_win import OpenStatus
        indicator = OpenStatus()
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            indicator.close()
            self.status = 'unavailable'
            # Require three heartbeat intervals before clearing accumulated backoff.
            self._stable_registration = time.monotonic() - opened_at >= 15
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            unused = self.owned_session
            if unused is not None and unused is not handed:
                self.owned_session = handed
                session = self.service.session
                if session is not None and self.service.session_id == unused[2]:
                    await self.service.stop_session(session)

    async def _listen(self, ws, offers, writes, check, notices=None):
        next_beat = time.monotonic() + 5
        try:
            while self.current():
                remaining = next_beat - time.monotonic()
                if remaining <= 0:
                    async with writes:
                        if not self.current() or self.status != 'ready':
                            return
                        if check:
                            check()
                        await ws.send_json({'type': 'HEARTBEAT'})
                    next_beat = time.monotonic() + 5
                    continue
                try:
                    frame = await ws.receive(timeout=remaining)
                except TimeoutError:
                    continue
                if frame.type == aiohttp.WSMsgType.PING:
                    async with writes:
                        if not self.current() or self.status != 'ready':
                            return
                        if check:
                            check()
                        await ws.pong(frame.data)
                    continue
                if frame.type == aiohttp.WSMsgType.PONG:
                    continue
                if frame.type != aiohttp.WSMsgType.TEXT:
                    raise OSError('Rendezvous closed')
                try:
                    packet = json.loads(frame.data)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(packet, dict):
                    continue
                kind = packet.get('type')
                if kind in ('ERROR', 'ID-TAKEN', 'INVALID-KEY'):
                    raise OSError('Rendezvous registration rejected')
                if kind == 'OFFER':
                    payload=packet.get("payload")
                    call=payload.get("connectionId") if isinstance(payload,dict) else None
                    queue = notices if notices is not None and isinstance(call,str) and NOTICE_ID.fullmatch(call) else offers
                    if not queue.full():
                        queue.put_nowait(packet)
        finally:
            self.status = 'unavailable'

    async def dial(self, registration):
        from fold40_signal import register
        await register(self, registration, self.current)

    async def run(self):
        delay = 4
        while self.current():
            self.status = 'connecting'
            self._stable_registration = False
            try:
                await self.dial(secrets.token_hex(24))
            except (OSError, aiohttp.ClientError, TimeoutError, ValueError):
                pass
            if self._stable_registration:
                delay = 4
            self.status = 'unavailable'
            if not self.current():
                break
            await asyncio.sleep(delay + secrets.randbelow(3))
            delay = min(delay * 2, 90)

    def start(self):
        self.task = asyncio.create_task(self.run())

    async def stop(self):
        self._stopped = True
        self.status = 'unavailable'
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        if self.owned_session and self.owned_session[2] == self.service.session_id:
            await self.service.stop_session()
