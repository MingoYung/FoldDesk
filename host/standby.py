"""Bounded suspension on an existing authenticated transport. No new listener."""
import asyncio
import threading
import inspect
import time

from session_labels import status_fields

from aiortc import VideoStreamTrack
from aiortc.mediastreams import MediaStreamError


class Standby:
    """Mutated on the session event loop. Capture workers only read the revision."""
    def __init__(self):
        self.alerts = None
        self.revision = 0
        self.last_id = 0
        self.paused = False
        self.display_until_ms = 0  # Local UI only. Session expiry uses the monotonic clock.
        self.ready = asyncio.Event()
        self.ready.set()
        self.capture = threading.Event()
        self.capture.set()

    def command(self, msg):
        kind = msg.get('type')
        if kind == 'standby':
            ident, seconds = msg.get('id'), msg.get('seconds')
            if (type(ident) is not int or not 0 < ident <= 2147483647 or
                    type(seconds) is not int or not 1 <= seconds <= 1800):
                raise ValueError('无效的后台保持时长')
            if self.paused or ident <= self.last_id:
                return 'ignore'
            self.last_id = ident
            self.paused = True
            self.display_until_ms = int(time.time() * 1000) + seconds * 1000
            self.revision += 1
            self.capture.clear()
            self.ready.clear()
            if self.alerts:
                self.alerts.start(msg.get('noticeMask'), ident, seconds)
            return 'pause'
        if kind == 'resume':
            ident = msg.get('id')
            if not self.paused or type(ident) is not int or ident != self.last_id:
                return 'ignore'
            self.stop_notices()
            self.revision += 1
            self.paused = False
            self.display_until_ms = 0
            self.ready.set()
            self.capture.set()
            return 'resume'
        if kind == 'noticeAck':
            if self.paused and self.alerts and type(msg.get('id')) is int and msg['id']==self.last_id:
                self.alerts.confirm(msg.get('noticeId'))
            return 'ignore'
        if self.paused and kind != 'disconnect':
            return 'ping' if kind == 'ping' else 'ignore'
        return None

    def stop_notices(self):
        if self.alerts:
            self.alerts.stop()

    def reply(self):
        return dict(type='standbyAck', id=self.last_id, paused=self.paused)


class StandbyAlerts:
    """Supplement the independent poll for an opted-in, paired standby only.
    Never mark a phone online, drain a queue or refresh a lease merely by sending.
    """
    events = ('done','fail','start','progress','ask')

    def __init__(self, hub, send):
        self.hub,self.send=hub,send
        self.task=None
        self.sent={}
        self.receipts=set()

    def start(self, mask, ident, seconds):
        self.stop()
        if type(mask) is not int or not 1<=mask<=31 or not self.hub._pair_hash:
            return
        self.epoch=self.hub._epoch
        self.until=time.monotonic()+seconds
        selected={s for i,s in enumerate(self.events) if mask & (1<<i)}
        self.task=asyncio.create_task(self.run(ident,selected))

    def stop(self):
        if self.task:
            self.task.cancel()
            self.task=None
        self.sent.clear()

    def valid(self):
        return (self.task is not None and not self.hub._closing and self.hub._epoch==self.epoch
                and bool(self.hub._pair_hash) and time.monotonic()<self.until)

    async def run(self, ident, selected):
        try:
            while self.valid():
                await asyncio.sleep(1)
                if not self.valid():
                    break
                now=self.hub._now()
                # The independent notification service always gets the first opportunity.
                for notice in self.hub.delivery_order(self.sent):
                    if (notice.epoch!=self.epoch or notice.state!='queued' or notice.event not in selected
                            or notice.expires_mono<=now or now-notice.created_mono<1.8
                            or notice.vendor_inflight or notice.blocked_reason or now-self.sent.get(notice.notice_id,-1000)<16):
                        continue
                    self.sent[notice.notice_id]=now
                    result=self.send(dict(type='standbyNotice',id=ident,epoch=self.epoch,
                                          item=status_fields(notice.wire_payload(),True)))
                    if inspect.isawaitable(result):
                        await result
                    break
        except (ConnectionError,RuntimeError):
            return

    def confirm(self, key):
        if not self.valid() or not isinstance(key,str) or key not in self.sent:
            return
        self.sent.pop(key)
        async def receipt():
            from aiohttp import web
            try:
                if self.valid():
                    await self.hub.handle_http_ack(dict(ackIds=[key],blocked=[],notificationsEnabled=True))
            except web.HTTPException:
                pass
        task=asyncio.create_task(receipt())
        self.receipts.add(task)
        task.add_done_callback(self.receipts.discard)


class PausableVideo(VideoStreamTrack):
    """Block before capture. Discard a frame that straddles either transition."""
    def __init__(self, source, standby):
        super().__init__()
        self.source = source
        self.standby = standby

    async def recv(self):
        while self.readyState == 'live':
            await self.standby.ready.wait()
            epoch = self.standby.revision
            frame = await self.source.recv()
            if not self.standby.paused and self.standby.revision == epoch:
                return frame
        raise MediaStreamError
