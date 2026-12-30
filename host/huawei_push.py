"""Optional single-device Huawei Android notification fallback.

The vendor interface accepts only an event enum, opaque ID, remaining lifetime
and a registered device. It has no reference to the task payload or to input.
"""
import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import re
import time

import aiohttp

from push_device import DeviceStore, MAX_IDLE, valid_token

TOKEN_URL = "https://oauth-login.cloud.huawei.com/oauth2/v3/token"
SEND_URL = "https://push-api.cloud.huawei.com/v1/{}/messages:send"
EVENTS = {"ask": "有任务等你确认", "done": "有任务已完成", "fail": "有任务需要查看"}
DELAY = 6.0


@dataclass(frozen=True, repr=False)
class Project:
    app: str
    client: str
    secret: str = field(repr=False)
    work_approved: bool = False  # Only after Huawei approves this app's task reminders.

    def __post_init__(self):
        if type(self.work_approved) is not bool:
            raise ValueError("invalid classification setting")
        if not all(isinstance(v, str) and re.fullmatch(r"[0-9]{5,32}", v)
                   for v in (self.app, self.client)):
            raise ValueError("invalid project IDs")
        if not isinstance(self.secret, str) or not re.fullmatch(r"[!-~]{8,512}", self.secret):
            raise ValueError("invalid project setting")


def config_path(folder):
    return Path(folder) / "push-android.dpapi"


def load_project(folder):
    if not folder:
        return None
    try:
        path = config_path(folder)
        if not path.is_file():
            return None
        from direct_identity import protect
        if path.resolve() != path or path.stat().st_size > 16384:
            return None
        return Project(**json.loads(protect(path.read_bytes(), decrypt=True)))
    except Exception:
        return None  # a missing/damaged optional configuration cannot stop the host


def payload(device, event, item, ttl, *, work_approved=False):
    if not re.fullmatch(r"ntc_[a-f0-9]{24}", item) or event not in EVENTS:
        raise ValueError("unsupported notification")
    notice = {
        "title": "Fold Desk", "body": EVENTS[event] + "，打开 Fold Desk 查看。",
        "channel_id": "folddesk_harness_tasks",
        "notify_id": 0x40000000 | int(item[-7:], 16),
        "foreground_show": True, "click_action": {"type": 1, "action": "cn.folddesk.live.PUSH_INBOX"},
    }
    android = {"ttl": str(min(300, max(1, int(ttl)))) + "s", "notification": notice}
    # Only this template requests a user action. Status updates are not WORK.
    if work_approved is True and event == "ask":
        android["category"] = "WORK"
    return {"validate_only": False, "message": {"token": [device], "android": android}}


def vendor_code(data):
    value = str(data.get("code", "")) if isinstance(data, dict) else ""
    return value if re.fullmatch(r"[0-9]{8}", value) else None


def auth_rejected(http, code):
    # A proxy/5xx result is ambiguous even when its body resembles a vendor error.
    return http == 401 or (http in (200, 400, 403) and code == "80200001")


class VendorError(Exception):
    def __init__(self, http, code=None):
        super().__init__("vendor response error")
        self.http, self.code = http, code


async def post_json(url, **params):
    # Never surface response bodies, headers, grant values or provider descriptions.
    timeout = aiohttp.ClientTimeout(total=5, connect=3)
    async with aiohttp.ClientSession(trust_env=False, timeout=timeout) as client:
        async with client.post(url, allow_redirects=False, **params) as response:
            content = b""
            async for part in response.content.iter_chunked(4096):
                content += part
                if len(content) > 16384:
                    raise VendorError(response.status)
            try:
                data = json.loads(content)
            except (ValueError, RecursionError):
                raise VendorError(response.status) from None
            if response.status != 200 or not isinstance(data, dict):
                raise VendorError(response.status, vendor_code(data))
            return data


class Sender:
    def __init__(self, project, post=post_json):
        self.project, self.post = project, post
        self._token, self._until = "", 0
        self._lock = asyncio.Lock()

    async def access(self):
        async with self._lock:
            now = time.monotonic()
            if self._token and now < self._until:
                return self._token
            data = await self.post(TOKEN_URL, data={
                "grant_type": "client_credentials", "client_id": self.project.client,
                "client_secret": self.project.secret})
            value = data.get("access_token")
            if not isinstance(value, str) or not re.fullmatch(r"[!-~]{8,8192}", value):
                raise ValueError("bad OAuth response")
            self._until = now + max(0, min(3600, int(data.get("expires_in", 0))) - 90)
            self._token = value
            return value

    async def send(self, access, device, event, item, ttl):
        try:
            reply = await self.post(SEND_URL.format(self.project.app),
                                    headers={"Authorization": "Bearer " + access},
                                    json=payload(device, event, item, ttl,
                                                 work_approved=self.project.work_approved))
            status, code = 200, vendor_code(reply)
        except VendorError as error:
            status, code = error.http, error.code
        if auth_rejected(status, code) and self._token == access:
            self._until = 0
        return status, code


class Fallback:
    """One paired device, one serial sender, independent of remote-control liveness."""
    def __init__(self, hub, sender, delay=DELAY, *, folder=None, wall=time.time):
        self.hub, self.sender, self.delay = hub, sender, delay
        self.wall = wall
        self.store = DeviceStore(folder) if folder else None
        self.tasks = set()
        self.serial = asyncio.Condition()
        self.waiting = {}
        self.sending = None
        self.timer = None
        self.reset(erase=False)
        if self.store:
            now = self.wall()
            saved = self.store.restore(sender.project.app, hub._pair_hash, hub._phone_events, now)
            if saved:
                self.device, hub._phone_events, self.start, self.end = saved
                self.until = hub._now() + self.end - now
                self.saved_at = self.start
                self.restored = True
                self.state = "ready"
                # The lease attests permission at registration, never present-day liveness.
                self.arm()

    def reset(self, *, erase=True, reason="unbound", current=None):
        if self.timer:
            self.timer.cancel()
            self.timer = None
        for task in tuple(self.tasks):
            if task is not current:
                task.cancel()
        self.device = ""
        self.last_result = None
        self.start = self.end = self.until = self.saved_at = 0
        self.restored = False
        self.state = reason
        if erase and self.store:
            self.store.clear()
        self.allow_backfill = reason == "unbound"
        if reason == "unbound":
            self.rejected = None
            self.last_code = self.last_http = self.last_when = self.last_skip = None

    def remaining(self):
        now = self.wall()
        if not self.device or now < self.start:
            return 0
        return max(0, min(self.until - self.hub._now(), self.end - now))

    def arm(self):
        if self.timer:
            self.timer.cancel()
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return  # Construction before the event loop. Every use still checks the lease.
        self.timer = loop.call_later(self.remaining(), self.expire)

    def expire(self):
        if self.device and not self.remaining():
            self.reset(reason="expired")
        elif self.device:
            self.arm()

    async def close(self):
        self.reset(erase=False)
        await asyncio.gather(*tuple(self.tasks), return_exceptions=True)

    def persist(self):
        if self.store:
            self.store.save(self.sender.project.app, self.hub._pair_hash, self.hub._phone_events,
                            self.device, self.start, self.end)
            self.saved_at = self.start

    def sync(self, msg, enabled, events_changed=False):
        # Only called after authenticated /notice/pull or paired poll.
        if self.device and not self.remaining():
            self.reset(reason="expired")
        if enabled and self.hub._pair_hash and msg == {"state": "pending"}:
            self.allow_backfill = True
            if self.device and events_changed:
                self.persist()  # Filter change cannot renew a lease.
            return
        token = msg.get("token") if isinstance(msg, dict) else None
        if (not enabled or not self.hub._pair_hash or not valid_token(token)
                or msg.get("app") != self.sender.project.app):
            if self.device or self.state != "unbound" or (self.store and self.store.fault):
                self.reset()
            self.allow_backfill = False
            for rec in self.hub._pending.values():
                rec.vendor_backfill = False
            return
        if self.rejected == hashlib.sha256(token.encode()).digest():
            self.state = "invalid_token"
            return
        first = not self.device
        changed = token != self.device
        if changed and self.store and self.device:
            self.store.clear()
        if changed:
            self.last_result = None
        self.device = token
        self.rejected = None
        self.restored = False
        self.state = "ready"
        now = self.wall()
        self.start = int(now)
        self.end = self.start + MAX_IDLE
        self.until = self.hub._now() + self.end - now
        if changed or events_changed or self.start - self.saved_at >= 300:
            self.persist()
        self.arm()
        if first:
            for rec in self.hub._pending.values():
                if rec.vendor_backfill:
                    rec.vendor_backfill = False
                    self.schedule(rec, backfill=True)

    def diagnostics(self):
        ttl = self.remaining()
        return dict(pushBound=bool(ttl), pushTtlSeconds=int(ttl), pushRestored=self.restored and bool(ttl),
                    pushState=self.state if ttl or not self.device else "expired",
                    pushCacheFault=bool(self.store and self.store.fault),
                    lastPushCode=self.last_code, lastPushHttp=self.last_http,
                    lastPushAgeSeconds=None if self.last_when is None else max(0, int(self.hub._now()-self.last_when)),
                    lastPushSkipReason=self.last_skip)

    def phone_report(self):
        # Kept separate from registration. A successful re-bind is not a receipt.
        # Never include a token, task, URL, provider detail or message text.
        ttl = max(0, int(self.remaining()))
        result = {'ttl': ttl}
        if ttl and self.last_result:
            status, when, code = self.last_result
            age = max(0, int(self.hub._now() - when))
            if age < MAX_IDLE:
                result.update(result=status, age=age)
                if code and re.fullmatch(r'[0-9]{8}', code):
                    result['code'] = code
        return result

    def skip(self, rec):
        hub = self.hub
        if (hub._closing or not hub._pair_hash or rec.epoch != hub._epoch
                or hub.identity.data.get("phone") != hub._pair_hash):
            return "pair_or_closed"
        if rec.state != "queued" or hub._pending.get(rec.notice_id) is not rec:
            return "terminal"
        if rec.blocked_reason or hub._phone_notifications_enabled is False:
            return "blocked"
        if rec.event not in EVENTS or rec.event not in hub._phone_events:
            return "filtered"
        if rec.expires_mono - hub._now() < 1:
            return "notice_expired"
        if not self.device:
            return self.state
        if not self.remaining():
            return "expired"

    def schedule(self, rec, backfill=False):
        if rec.vendor_attempted or rec.vendor_scheduled:
            return
        rec.vendor_skip = self.last_skip = self.skip(rec)
        if rec.vendor_skip:
            rec.vendor_backfill = (self.allow_backfill and not backfill and rec.event == "ask"
                                   and rec.vendor_skip == "unbound")
            return
        rec.vendor_scheduled = True
        task = asyncio.create_task(self.delayed(rec))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def observe(self, rec, status, code):
        rec.vendor_http = self.last_http = status
        rec.vendor_code = self.last_code = code
        self.last_when = self.hub._now()
        self.last_skip = None

    def completed(self, status):
        # Diagnostics include each attempt. Report one complete outcome to the
        # phone even if an intervening authorization error needs a fresh grant.
        self.state = status
        self.last_result = (status, self.last_when, self.last_code)

    @asynccontextmanager
    async def turn(self, rec):
        # Preserve the direct-delivery window and one in-flight provider call.
        # A question can overtake waiting updates, never a send already under way.
        async with self.serial:
            self.waiting[rec.notice_id] = rec
            try:
                await self.serial.wait_for(lambda: self.sending is None and
                    min(self.waiting.values(), key=lambda r: (r.event != 'ask', r.seq)) is rec)
                self.sending = rec
            finally:
                self.waiting.pop(rec.notice_id, None)
                self.serial.notify_all()
        try:
            yield
        finally:
            async with self.serial:
                self.sending = None
                self.serial.notify_all()

    async def delayed(self, rec):
        device = None
        try:
            await asyncio.sleep(self.delay)
            async with self.turn(rec):
                for attempt in range(2):
                    reason = self.skip(rec)
                    if not reason:
                        device = None
                        access = await self.sender.access()
                        reason = self.skip(rec)
                    if reason:
                        rec.vendor_skip = self.last_skip = reason
                        return
                    # No blind requeue after a request may have reached the provider.
                    device = self.device
                    rec.vendor_inflight = rec.vendor_attempted = True
                    rec.vendor_attempts += 1
                    http, code = await self.sender.send(access, device, rec.event, rec.notice_id,
                                                        rec.expires_mono - self.hub._now())
                    if rec.epoch != self.hub._epoch or device != self.device:
                        rec.vendor_http, rec.vendor_code = http, code
                        rec.vendor_skip = "registration_changed"
                        return
                    self.observe(rec, http, code)
                    if code == "80300007" and http in (200, 400, 403):
                        self.reset(reason="invalid_token", current=asyncio.current_task())
                        self.rejected = hashlib.sha256(device.encode()).digest()
                        return
                    if attempt == 0 and auth_rejected(http, code):
                        rec.vendor_refresh = "401" if http == 401 else code
                        rec.vendor_inflight = False  # Direct receipt may win during grant renewal.
                        self.hub._pull_wake.set()
                        continue
                    rec.vendor_accepted = (http == 200 and code == "80000000")
                    self.completed("accepted" if rec.vendor_accepted else "declined")
                    return
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if rec.epoch != self.hub._epoch or (device and device != self.device):
                rec.vendor_skip = "registration_changed"
                return
            if isinstance(error, VendorError):
                self.observe(rec, error.http, error.code)
            else:
                self.observe(rec, None, None)
            rec.vendor_skip = self.last_skip = "send_error" if device else "oauth_error"
            self.completed("unavailable")
        finally:
            rec.vendor_scheduled = False
            rec.vendor_inflight = False
            if rec.vendor_attempted and rec.state == "queued" and rec.epoch == self.hub._epoch:
                self.hub.save_pending()
            self.hub._pull_wake.set()
