"""Paired-only Harness task progress notification hub for Fold Desk 0.6.2.

Manages:
- Strict plain-text validation & size limits (no command execution, no link opening).
- Per-pairing queue cap, TTL expiry, idempotency deduplication & conflict detection.
- Immediate purge of queue, receipts, and dedup history on revoke or re-pairing.
- Explicit distinction between PC-queued (`queued`) and phone-confirmed (`delivered`).
- Authenticated, rate-limited `/notice/pull` (long-poll) and `/notice/ack` handlers.
"""
import asyncio
from collections import OrderedDict, deque
from dataclasses import dataclass, field
import hashlib
import json
import re
import secrets
import time
import unicodedata

from aiohttp import web

from harness_pipe import HarnessPipeServer
from huawei_push import Fallback, Sender, load_project
from session_labels import resolve as resolve_label

VALID_EVENTS = frozenset({'start', 'progress', 'done', 'fail', 'ask'})
TASK_ID_RE = re.compile(r'^[A-Za-z0-9._:-]{1,64}$')
IDEMPOTENCY_RE = re.compile(r'^[A-Za-z0-9._:/-]{1,96}$')
NOTICE_ID_RE = re.compile(r'^ntc_[0-9a-f]{24}$')

MAX_TITLE_LEN = 120
MAX_BODY_LEN = 600
MAX_BODY_LINES = 8
MAX_STAGE_LEN = 80
MAX_SOURCE_LEN = 48
MAX_PENDING_NOTICES = 64
MAX_RETAINED_RECORDS = 512
DEFAULT_TTL_SECONDS = 1800
MIN_TTL_SECONDS = 30
MAX_TTL_SECONDS = 86400
MAX_WAIT_SECONDS = 30.0
DEFAULT_WAIT_SECONDS = 12.0
MAX_PULL_WAIT_SECONDS = 20.0
MAX_PULL_LIMIT = 32
MAX_ACK_BATCH = 32

IPC_PUBLISH_LIMIT_PER_MIN = 60
IPC_QUERY_LIMIT_PER_MIN = 240
HTTP_PULL_LIMIT_PER_MIN = 90
HTTP_ACK_LIMIT_PER_MIN = 180
PHONE_ONLINE_WINDOW_SECONDS = 8.0
NORMAL_RETRY_COOLDOWN_SECONDS = 2.0
BLOCKED_RETRY_COOLDOWN_SECONDS = 12.0


def _sanitize_single_line(value, max_len, field_name, required=False):
    if value is None:
        if required:
            raise ValueError(f'缺少必填字段 {field_name}。')
        return ''
    if not isinstance(value, str):
        raise ValueError(f'字段 {field_name} 必须是文本字符串。')
    cleaned = ''.join(
        ' ' if c in '\r\n\t' else c
        for c in value
        if not (unicodedata.category(c).startswith('C') and c not in '\r\n\t')
    )
    cleaned = ' '.join(cleaned.split()).strip()
    if required and not cleaned:
        raise ValueError(f'字段 {field_name} 不能为空。')
    if len(cleaned) > max_len:
        raise ValueError(f'字段 {field_name} 超出最大长度（{max_len} 字符）。')
    return cleaned


def _sanitize_body(value):
    if value is None:
        return ''
    if not isinstance(value, str):
        raise ValueError('字段 body 必须是文本字符串。')
    normalized = value.replace('\r\n', '\n').replace('\r', '\n')
    filtered = ''.join(
        c for c in normalized
        if c == '\n' or c == '\t' or not unicodedata.category(c).startswith('C')
    )
    lines = [line.rstrip() for line in filtered.split('\n')]
    while lines and not lines[0]:
        lines.pop(0)
    while lines and not lines[-1]:
        lines.pop()
    if len(lines) > MAX_BODY_LINES:
        raise ValueError(f'字段 body 最多允许 {MAX_BODY_LINES} 行纯文本。')
    result = '\n'.join(lines)
    if len(result) > MAX_BODY_LEN:
        raise ValueError(f'字段 body 超出最大长度（{MAX_BODY_LEN} 字符）。')
    return result


def _parse_optional_int(value, field_name, min_val, max_val, default=None):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f'字段 {field_name} 必须是整数。')
    if value < min_val or value > max_val:
        raise ValueError(f'字段 {field_name} 须在 {min_val}–{max_val} 之间。')
    return value


def _parse_wait_seconds(value, default=DEFAULT_WAIT_SECONDS, max_val=MAX_WAIT_SECONDS):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError('字段 waitSeconds 必须是数字。')
    if value != value or value < 0 or value > max_val:
        raise ValueError(f'字段 waitSeconds 须在 0–{int(max_val)} 秒之间。')
    return float(value)


@dataclass
class NoticeRecord:
    notice_id: str
    seq: int
    epoch: str
    event: str
    title: str
    body: str
    task_id: str
    stage: str
    progress: int | None
    source: str
    idempotency_key: str
    payload_hash: str
    created_at_ms: int
    expires_at_ms: int
    created_mono: float
    expires_mono: float
    session_code: str = ''
    session_title: str = ''
    state: str = 'queued'  # 'queued' | 'delivered' | 'expired'
    confirmed_at_ms: int = 0
    attempts: int = 0
    last_sent_mono: float = 0.0
    blocked_reason: str = ''
    blocked_mono: float = 0.0
    vendor_inflight: bool = False
    vendor_accepted: bool = False
    vendor_backfill: bool = False
    vendor_scheduled: bool = False
    vendor_attempted: bool = False
    vendor_attempts: int = 0
    vendor_http: int | None = None
    vendor_code: str | None = None
    vendor_skip: str | None = None
    vendor_refresh: str | None = None
    update_event: asyncio.Event = field(default_factory=asyncio.Event)

    def wire_payload(self):
        data = {
            'id': self.notice_id,
            'seq': self.seq,
            'event': self.event,
            'title': self.title,
            'body': self.body,
            'taskId': self.task_id,
            'stage': self.stage,
            'source': self.source,
            'createdAtMs': self.created_at_ms,
            'expiresAtMs': self.expires_at_ms,
        }
        if self.vendor_accepted:
            data['systemNotice'] = True
        if self.session_code:
            data.update(sessionCode=self.session_code,sessionTitle=self.session_title)
        if self.progress is not None:
            data['progress'] = self.progress
        return data


class SlidingRateLimiter:
    def __init__(self, limit, window_seconds=60.0):
        self.limit = limit
        self.window = window_seconds
        self.events = deque()

    def allow(self, now=None):
        now = time.monotonic() if now is None else now
        cutoff = now - self.window
        while self.events and self.events[0] <= cutoff:
            self.events.popleft()
        if len(self.events) >= self.limit:
            return False
        self.events.append(now)
        return True

    def retry_after(self, now=None):
        now = time.monotonic() if now is None else now
        if not self.events:
            return 1
        return max(1, int(self.window - (now - self.events[0])) + 1)


class HarnessNoticeHub:
    """In-memory paired-phone notification queue with local Named Pipe IPC."""

    def __init__(self, identity, *, enable_ipc=True, clock=None):
        self.identity = identity
        self.enable_ipc = enable_ipc
        self._clock = clock or time.monotonic
        self._pair_hash = identity.data.get('phone', '')
        self._epoch = secrets.token_urlsafe(12) if self._pair_hash else ''
        self._seq = 0
        self._pending: OrderedDict[str, NoticeRecord] = OrderedDict()
        self._records: OrderedDict[str, NoticeRecord] = OrderedDict()
        self._dedup: dict[str, str] = {}
        self._pull_wake = asyncio.Event()
        self._active_pulls = 0
        self._last_phone_poll_mono = 0.0
        self._last_delivery_mono = 0.0
        self._phone_notifications_enabled: bool | None = None
        self._phone_events = VALID_EVENTS
        self._ipc_publish_limit = SlidingRateLimiter(IPC_PUBLISH_LIMIT_PER_MIN)
        self._ipc_query_limit = SlidingRateLimiter(IPC_QUERY_LIMIT_PER_MIN)
        self._http_pull_limit = SlidingRateLimiter(HTTP_PULL_LIMIT_PER_MIN)
        self._http_ack_limit = SlidingRateLimiter(HTTP_ACK_LIMIT_PER_MIN)
        self._pipe_server = None
        self._closing = False
        project = load_project(getattr(identity, 'folder', None)) if enable_ipc else None
        self.memory = None
        self._host_epoch = secrets.token_hex(8)
        self.fallback = Fallback(self, Sender(project), folder=identity.folder) if project else None

    def save_pending(self):
        if self.memory:
            self.memory.save()

    def _now(self):
        return self._clock()

    @property
    def pipe_name(self):
        if self._pipe_server is not None:
            return self._pipe_server.pipe_name
        from harness_pipe import pipe_name_for_state_dir
        return pipe_name_for_state_dir(self.identity.folder)

    def attach_app(self, app):
        if not self.enable_ipc:
            return
        app.on_startup.append(self._on_app_startup)
        app.on_cleanup.append(self._on_app_cleanup)

    async def _on_app_startup(self, _app):
        self._closing = False
        self._sync_pair_state()
        if self.fallback and self.fallback.device:
            self.fallback.arm()
        if self._pipe_server is None:
            self._pipe_server = HarnessPipeServer(
                self.identity.folder, self.handle_ipc_request, asyncio.get_running_loop())
            self._pipe_server.start(asyncio.get_running_loop())

    async def _on_app_cleanup(self, _app):
        self._closing = True
        self._wake_all_waiters()
        if self.fallback:
            await self.fallback.close()
        if self._pipe_server is not None:
            server = self._pipe_server
            self._pipe_server = None
            await asyncio.to_thread(server.stop)

    def _wake_all_waiters(self):
        self._pull_wake.set()
        for rec in list(self._records.values()):
            rec.update_event.set()

    def _sync_pair_state(self):
        current = self.identity.data.get('phone', '')
        if current != self._pair_hash:
            self.on_pair_changed(current)

    def on_pair_changed(self, new_pair_hash):
        """Immediately wipe queue, receipts, and dedup keys on revoke or re-pairing."""
        if self.fallback:
            self.fallback.reset()
        old_records = list(self._records.values())
        self._pair_hash = new_pair_hash or ''
        self._epoch = secrets.token_urlsafe(12) if self._pair_hash else ''
        self._seq = 0
        self._pending.clear()
        if self.memory:
            self.memory.clear()
            if self._pair_hash:
                self.save_pending()
        self._records.clear()
        self._dedup.clear()
        self._last_phone_poll_mono = 0.0
        self._last_delivery_mono = 0.0
        self._phone_notifications_enabled = None
        self._phone_events = VALID_EVENTS
        self._pull_wake.set()
        for rec in old_records:
            rec.update_event.set()

    def _prune_expired(self, now=None):
        now = self._now() if now is None else now
        expired_ids = [nid for nid, rec in self._pending.items() if now >= rec.expires_mono]
        for nid in expired_ids:
            rec = self._pending.pop(nid, None)
            if rec is not None and rec.state == 'queued':
                rec.state = 'expired'
                rec.update_event.set()
        if expired_ids:
            self.save_pending()
        while len(self._records) > MAX_RETAINED_RECORDS:
            oldest_id, oldest = next(iter(self._records.items()))
            if oldest_id in self._pending:
                # Never evict a live pending item ahead of completed/expired records.
                self._records.move_to_end(oldest_id)
                if len(self._pending) >= MAX_RETAINED_RECORDS:
                    break
                continue
            self._records.pop(oldest_id, None)
            if oldest.idempotency_key and self._dedup.get(oldest.idempotency_key) == oldest_id:
                self._dedup.pop(oldest.idempotency_key, None)

    def _phone_online(self, now=None):
        now = self._now() if now is None else now
        if not self._pair_hash:
            return False
        if self._active_pulls > 0:
            return True
        return self._last_phone_poll_mono > 0 and (now - self._last_phone_poll_mono) <= PHONE_ONLINE_WINDOW_SECONDS

    def _format_record_reply(self, rec, *, deduplicated=False, wait_timed_out=False):
        now = self._now()
        if rec.state == 'queued' and now >= rec.expires_mono:
            self._prune_expired(now)
        phone_online = self._phone_online(now)
        confirmed = rec.state == 'delivered'
        queued = rec.state == 'queued'
        if confirmed:
            msg = '手机端已发出 Android 系统通知并回传有效确认（仅代表手机系统已接收处理，不保证用户已查看或阅读）。'
        elif rec.state == 'filtered':
            msg = '手机未选择此类提醒，已跳过，没有发送系统通知。'
        elif queued:
            if rec.blocked_reason:
                msg = (f'通知仅已在本机入队暂存，手机未能弹出系统通知（原因：{rec.blocked_reason}）。'
                       '请检查手机系统通知权限或通知开关，TTL 内恢复后将自动补发。')
            elif wait_timed_out:
                msg = '等待手机确认已超时；通知仍在本机 Fold Desk 队列暂存（尚未获手机确认），TTL 内恢复直连后将自动补发。'
            elif not phone_online:
                msg = '通知仅已在本机入队暂存，尚未收到手机确认（手机通知接收未开启或暂未直连，TTL 内恢复后将自动补发）。'
            else:
                msg = '通知仅已在本机入队暂存（未等待回执），待手机发出系统通知并回执后方为已确认。'
        else:
            msg = '通知已超过 TTL 过期，未收到手机确认。'
        reply = {
            'ok': confirmed or queued,
            'status': rec.state,
            'queued': queued,
            'phoneConfirmed': confirmed,
            'waitTimedOut': bool(queued and wait_timed_out),
            'deduplicated': deduplicated,
            'noticeId': rec.notice_id,
            'taskId': rec.task_id,
            'event': rec.event,
            'stage': rec.stage,
            'pendingCount': len(self._pending),
            'queueLimit': MAX_PENDING_NOTICES,
            'phoneOnline': phone_online,
            'phoneNotificationsEnabled': self._phone_notifications_enabled,
            'createdAtMs': rec.created_at_ms,
            'expiresAtMs': rec.expires_at_ms,
            'message': msg,
        }
        if rec.progress is not None:
            reply['progress'] = rec.progress
        if rec.confirmed_at_ms:
            reply['confirmedAtMs'] = rec.confirmed_at_ms
        if rec.blocked_reason and not confirmed:
            reply['phoneBlockedReason'] = rec.blocked_reason
        reply.update(self._push_health())
        reply.update(pushAttempted=rec.vendor_attempted, pushAttempts=rec.vendor_attempts,
                     pushCode=rec.vendor_code, pushHttp=rec.vendor_http, vendorAccepted=rec.vendor_accepted,
                     pushRefreshReason=rec.vendor_refresh,
                     pushSkipReason=rec.vendor_skip if self.fallback else "not_configured")
        return reply

    async def handle_ipc_request(self, req):
        self._sync_pair_state()
        self._prune_expired()
        op = req.get('op')
        if op == 'health':
            now = self._now()
            if not self._ipc_query_limit.allow(now):
                return self._error('rate_limited', '本机查询过于频繁，请稍后重试。',
                                   retryAfterSeconds=self._ipc_query_limit.retry_after(now))
            return self._handle_health()
        if op == 'status':
            now = self._now()
            if not self._ipc_query_limit.allow(now):
                return self._error('rate_limited', '本机查询过于频繁，请稍后重试。',
                                   retryAfterSeconds=self._ipc_query_limit.retry_after(now))
            return await self._handle_status(req)
        if op == 'publish':
            now = self._now()
            if not self._ipc_publish_limit.allow(now):
                return self._error('rate_limited', '本机通知发送过于频繁，已限流，请按 retryAfterSeconds 退避后复用原幂等键重试。',
                                   retryAfterSeconds=self._ipc_publish_limit.retry_after(now))
            return await self._handle_publish(req)
        return self._error('invalid_argument', '不支持的本机通知操作。')

    def _error(self, status, message, **extra):
        data = {
            'ok': False,
            'status': status,
            'queued': False,
            'phoneConfirmed': False,
            'deduplicated': False,
            'pendingCount': len(self._pending),
            'queueLimit': MAX_PENDING_NOTICES,
            'message': message,
        }
        data.update(extra)
        return data

    def _push_health(self):
        fields = self.fallback.diagnostics() if self.fallback else dict(
            pushBound=False, pushTtlSeconds=0, pushRestored=False, pushCacheFault=False,
            pushState="not_configured", lastPushCode=None, lastPushHttp=None,
            lastPushAgeSeconds=None, lastPushSkipReason="not_configured")
        return dict(hostEpoch=self._host_epoch, pushConfigured=self.fallback is not None, **fields)

    def _handle_health(self):
        paired = bool(self._pair_hash)
        now = self._now()
        phone_online = self._phone_online(now)
        def age(when):
            return max(0, int(now - when)) if when and paired else None
        device_name = self.identity.data.get('deviceName') or ('已配对手机' if paired else '')
        if not paired:
            msg = '本机 Fold Desk 服务可用，但尚未配对手机；当前不会入队或发送通知。'
        elif phone_online and self._phone_notifications_enabled is False:
            msg = '本机 Fold Desk 服务可用且手机通道已连入，但手机系统通知权限未开启或渠道被关闭（仅本机就绪检查，不确认任何单条消息）。'
        elif phone_online:
            msg = '本机 Fold Desk 服务可用、已配对且近期收到手机轮询（仅证明本机 CLI/服务可用，不确认任何单条通知送达）。'
        else:
            msg = '本机 Fold Desk 服务可用且已配对，当前未检测到手机在线拉取；发送的通知将先入本机队列暂存（不确认任何单条通知送达）。'
        return {
            'ok': True,
            'status': 'ready' if paired else 'unpaired',
            **self._push_health(),
            **(self.memory.diagnostics() if self.memory else {}),
            'paired': paired,
            'deviceName': device_name,
            'phoneOnline': phone_online,
            'pullActive': paired and self._active_pulls > 0,
            'lastRequestAgeSeconds': age(self._last_phone_poll_mono),
            'lastDeliveryAgeSeconds': age(self._last_delivery_mono),
            'phoneNotificationsEnabled': self._phone_notifications_enabled,
            'pendingCount': len(self._pending),
            'queueLimit': MAX_PENDING_NOTICES,
            'queued': False,
            'phoneConfirmed': False,
            'message': msg,
        }

    async def _await_confirmation(self, rec, wait_seconds):
        if wait_seconds <= 0 or rec.state != 'queued':
            return
        deadline = self._now() + wait_seconds
        epoch = rec.epoch
        while not self._closing and self._epoch == epoch and rec.state == 'queued':
            now = self._now()
            if now >= rec.expires_mono:
                self._prune_expired(now)
                break
            if rec.blocked_reason and rec.blocked_mono >= rec.created_mono:
                # Phone explicitly reported it cannot display system notifications right now.
                break
            remaining = min(deadline - now, rec.expires_mono - now)
            if remaining <= 0:
                break
            rec.update_event.clear()
            # Re-check immediately after clearing to avoid missed wakeups.
            if self._epoch != epoch or rec.state != 'queued' or self._closing:
                break
            try:
                await asyncio.wait_for(rec.update_event.wait(), timeout=min(remaining, 1.0))
            except TimeoutError:
                continue

    async def _handle_status(self, req):
        if not self._pair_hash:
            return self._error('unpaired', '当前未配对手机（或手机授权已撤销），无可用通知记录。')
        notice_id = req.get('noticeId')
        idem = req.get('idempotencyKey')
        try:
            wait_seconds = _parse_wait_seconds(req.get('waitSeconds'), default=0.0)
        except ValueError as exc:
            return self._error('invalid_argument', str(exc))
        rec = None
        if isinstance(notice_id, str) and notice_id:
            if not NOTICE_ID_RE.match(notice_id):
                return self._error('invalid_argument', '无效的 noticeId 格式。')
            rec = self._records.get(notice_id)
        elif isinstance(idem, str) and idem:
            if not IDEMPOTENCY_RE.match(idem):
                return self._error('invalid_argument', '无效的 idempotencyKey 格式。')
            mapped = self._dedup.get(idem)
            rec = self._records.get(mapped) if mapped else None
        else:
            return self._error('invalid_argument', '查询状态需要提供 noticeId 或 idempotencyKey。')
        if rec is None:
            return self._error('not_found', '未找到对应的通知记录（可能已撤销配对、服务已重启或记录已清理）。')
        epoch = rec.epoch
        await self._await_confirmation(rec, wait_seconds)
        self._sync_pair_state()
        if not self._pair_hash or self._epoch != epoch:
            return self._error('unpaired', '等待期间手机配对已撤销或变更，历史通知已清除。')
        timed_out = wait_seconds > 0 and rec.state == 'queued' and not rec.blocked_reason
        return self._format_record_reply(rec, deduplicated=False, wait_timed_out=timed_out)

    async def _handle_publish(self, req):
        if not self._pair_hash:
            return self._error('unpaired', '本机 Fold Desk 当前未配对手机，拒绝入队通知。请先在 Fold Desk 配对手机。')
        try:
            event = req.get('event')
            if not isinstance(event, str) or event not in VALID_EVENTS:
                raise ValueError('字段 event 必须是 start、progress、ask、done 或 fail。')
            title = _sanitize_single_line(req.get('title'), MAX_TITLE_LEN, 'title', required=True)
            body = _sanitize_body(req.get('body'))
            task_id = _sanitize_single_line(req.get('taskId'), 64, 'taskId', required=False)
            if task_id and not TASK_ID_RE.match(task_id):
                raise ValueError('字段 taskId 仅允许字母、数字及 . _ : -（1–64 字符）。')
            stage = _sanitize_single_line(req.get('stage'), MAX_STAGE_LEN, 'stage', required=False)
            progress = _parse_optional_int(req.get('progress'), 'progress', 0, 100, default=None)
            source = _sanitize_single_line(req.get('source'), MAX_SOURCE_LEN, 'source', required=False)
            idem = _sanitize_single_line(req.get('idempotencyKey'), 96, 'idempotencyKey', required=False)
            if idem and not IDEMPOTENCY_RE.match(idem):
                raise ValueError('字段 idempotencyKey 仅允许字母、数字及 . _ : / -（1–96 字符）。')
            ttl_seconds = _parse_optional_int(
                req.get('ttlSeconds'), 'ttlSeconds', MIN_TTL_SECONDS, MAX_TTL_SECONDS,
                default=DEFAULT_TTL_SECONDS)
            wait_seconds = _parse_wait_seconds(req.get('waitSeconds'), default=DEFAULT_WAIT_SECONDS)
        except ValueError as exc:
            return self._error('invalid_argument', str(exc))

        reference = req.get('sessionRef')
        if not isinstance(reference,str) or len(reference)>48 or not re.fullmatch('fd-[a-f0-9]{32}',task_id):
            reference = ''
        canonical = json.dumps(
            [event, title, body, task_id, stage, progress, source, reference],
            ensure_ascii=False, separators=(',', ':')
        ).encode('utf-8')
        payload_hash = hashlib.sha256(canonical).hexdigest()

        if idem:
            existing_id = self._dedup.get(idem)
            existing = self._records.get(existing_id) if existing_id else None
            if existing is not None:
                if existing.payload_hash != payload_hash:
                    return self._error(
                        'idempotency_conflict',
                        '该 idempotencyKey 已被不同内容的通知使用，请更换新的幂等 ID。',
                        noticeId=existing.notice_id)
                epoch = existing.epoch
                await self._await_confirmation(existing, wait_seconds)
                self._sync_pair_state()
                if not self._pair_hash or self._epoch != epoch:
                    return self._error('unpaired', '等待期间手机配对已撤销或变更，通知已清除。')
                timed_out = wait_seconds > 0 and existing.state == 'queued' and not existing.blocked_reason
                return self._format_record_reply(existing, deduplicated=True, wait_timed_out=timed_out)

        now_mono = self._now()
        self._prune_expired(now_mono)
        if len(self._pending) >= MAX_PENDING_NOTICES:
            return self._error(
                'queue_full',
                f'待发通知队列已满（上限 {MAX_PENDING_NOTICES} 条未确认通知），已拒绝新通知以防覆盖丢失。')

        # Title lookup is local, read-only and bounded. Recheck pairing and dedup
        # after yielding so a rename or concurrent publication cannot race a revoke.
        code, label = '', ''
        if reference:
            epoch = self._epoch
            try:
                code,label = await asyncio.wait_for(asyncio.to_thread(resolve_label,source,reference),.65)
            except TimeoutError:
                code=hashlib.sha256((source+'|'+reference).encode()).hexdigest()[:8].upper()
            self._sync_pair_state()
            if not self._pair_hash or self._epoch!=epoch:
                return self._error('unpaired','配对已变化，未发送会话提醒。')
            if idem and idem in self._dedup:
                return await self._handle_publish(req)
            if len(self._pending)>=MAX_PENDING_NOTICES:
                return self._error('queue_full','待送提醒已满。')
            now_mono=self._now()
        now_ms = int(time.time() * 1000)
        self._seq += 1
        notice_id = 'ntc_' + secrets.token_hex(12)
        rec = NoticeRecord(
            notice_id=notice_id,
            seq=self._seq,
            epoch=self._epoch,
            event=event,
            title=title,
            body=body,
            task_id=task_id,
            stage=stage,
            progress=progress,
            source=source,
            idempotency_key=idem,
            payload_hash=payload_hash,
            session_code=code,session_title=label,
            created_at_ms=now_ms,
            expires_at_ms=now_ms + ttl_seconds * 1000,
            created_mono=now_mono,
            expires_mono=now_mono + ttl_seconds,
        )
        self._pending[notice_id] = rec
        self._records[notice_id] = rec
        if idem:
            self._dedup[idem] = notice_id
        self._prune_expired(now_mono)
        self._pull_wake.set()

        epoch = rec.epoch
        if self.fallback:
            self.fallback.schedule(rec)
        self.save_pending()
        await self._await_confirmation(rec, wait_seconds)
        self._sync_pair_state()
        if not self._pair_hash or self._epoch != epoch:
            return self._error('unpaired', '等待期间手机配对已撤销或变更，通知已清除。')
        timed_out = wait_seconds > 0 and rec.state == 'queued' and not rec.blocked_reason
        return self._format_record_reply(rec, deduplicated=False, wait_timed_out=timed_out)

    def _filter_pending(self, events, now):
        self._prune_expired(now)
        prior = len(self._pending)
        for nid, rec in list(self._pending.items()):
            if rec.event not in events:
                self._pending.pop(nid, None)
                rec.state = 'filtered'
                rec.blocked_reason = ''
                rec.update_event.set()
        if len(self._pending) != prior:
            self.save_pending()

    def delivery_order(self, last_sent=None):
        """First attempts before retries, questions before routine updates in the same round.

        Rotate retries by oldest attempt. A lost ACK must not starve the rest of the queue.
        Standby has separate receipts and therefore its own last-attempt clock.
        """
        def order(rec):
            at = rec.last_sent_mono if last_sent is None else last_sent.get(rec.notice_id, 0.0)
            return (at, rec.event != 'ask')
        return sorted(self._pending.values(), key=order)

    def _collect_due_notices(self, limit, now, force_retry=False):
        self._prune_expired(now)
        due = []
        # Preserve chronological task updates if the whole queue fits in this batch.
        ordered = self._pending.values() if len(self._pending) <= limit else self.delivery_order()
        for rec in ordered:
            if rec.state != 'queued' or rec.vendor_inflight:
                continue
            if rec.last_sent_mono == 0.0 or force_retry:
                due.append(rec)
            else:
                cooldown = (BLOCKED_RETRY_COOLDOWN_SECONDS if rec.blocked_reason
                            else NORMAL_RETRY_COOLDOWN_SECONDS)
                if now - rec.last_sent_mono >= cooldown:
                    due.append(rec)
            if len(due) >= limit:
                break
        return due

    def _next_retry_delay(self, now):
        soonest = None
        for rec in self._pending.values():
            if rec.state != 'queued' or rec.vendor_inflight:
                continue
            if rec.last_sent_mono == 0.0:
                return 0.0
            cooldown = (BLOCKED_RETRY_COOLDOWN_SECONDS if rec.blocked_reason
                        else NORMAL_RETRY_COOLDOWN_SECONDS)
            wait = cooldown - (now - rec.last_sent_mono)
            if wait <= 0:
                return 0.0
            if soonest is None or wait < soonest:
                soonest = wait
        return soonest

    async def handle_http_pull(self, msg, verify_phone):
        self._sync_pair_state()
        now = self._now()
        if not self._http_pull_limit.allow(now):
            raise web.HTTPTooManyRequests(
                text='通知拉取过于频繁，请稍后重试。',
                headers={'Retry-After': str(self._http_pull_limit.retry_after(now))})
        try:
            wait_seconds = _parse_wait_seconds(
                msg.get('waitSeconds'), default=MAX_PULL_WAIT_SECONDS, max_val=MAX_PULL_WAIT_SECONDS)
            limit = _parse_optional_int(
                msg.get('limit'), 'limit', 1, MAX_PULL_LIMIT, default=16)
        except ValueError as exc:
            raise web.HTTPBadRequest(text=str(exc))

        # Older clients omit the field. Never treat a malformed selection as consent
        # to discard queued messages. A later pull supersedes any stale selection.
        events = VALID_EVENTS
        if 'events' in msg:
            raw = msg['events']
            if (not isinstance(raw, list) or not 1 <= len(raw) <= len(VALID_EVENTS)
                    or any(not isinstance(e, str) or e not in VALID_EVENTS for e in raw)
                    or len(set(raw)) != len(raw)):
                raise web.HTTPBadRequest(text='无效的任务通知类型')
            events = frozenset(raw)
        verify_phone()
        changed = self._phone_events != events
        if changed:
            self._phone_events = events
            self._pull_wake.set()
        notif_enabled = msg.get('notificationsEnabled')
        if isinstance(notif_enabled, bool):
            was_disabled = self._phone_notifications_enabled is False
            self._phone_notifications_enabled = notif_enabled
            if notif_enabled and was_disabled:
                # User re-enabled notifications on phone; clear blocked cooldown immediately.
                for rec in self._pending.values():
                    rec.blocked_reason = ''
                    rec.last_sent_mono = 0.0

        if self.fallback:
            self.fallback.sync(msg.get('androidPush'), notif_enabled is True, changed)
        def system_status():
            if 'androidPush' not in msg:
                return {}
            status = {'pushState': self.fallback.state if self.fallback else 'not_configured'}
            if self.fallback and msg.get('pushReport') == 1 and isinstance(msg['androidPush'], dict):
                status['pushReport'] = self.fallback.phone_report()
            return status
        epoch = self._epoch
        self._last_phone_poll_mono = now
        self._active_pulls += 1
        try:
            deadline = now + wait_seconds
            while not self._closing and self._epoch == epoch and events == self._phone_events:
                verify_phone()
                now = self._now()
                if events != VALID_EVENTS and self._pending:
                    verify_phone()
                    self._filter_pending(events, now)
                due = self._collect_due_notices(limit, now)
                if due:
                    for rec in due:
                        rec.last_sent_mono = now
                        rec.attempts += 1
                    verify_phone()
                    return {
                        'epoch': epoch,
                        'serverTimeMs': int(time.time() * 1000),
                        **system_status(),
                        'notices': [rec.wire_payload() for rec in due],
                        'pendingCount': len(self._pending),
                    }
                remaining = deadline - now
                if remaining <= 0:
                    break
                retry_wait = self._next_retry_delay(now)
                step = remaining if retry_wait is None else min(remaining, retry_wait)
                if step <= 0:
                    continue
                self._pull_wake.clear()
                # Re-check in case a notice arrived right before clear().
                if self._collect_due_notices(1, self._now()) or self._epoch != epoch or self._closing:
                    continue
                try:
                    await asyncio.wait_for(self._pull_wake.wait(), timeout=min(step, 2.0))
                except TimeoutError:
                    continue
            verify_phone()
            return {
                'epoch': self._epoch,
                'serverTimeMs': int(time.time() * 1000),
                **system_status(),
                'notices': [],
                'pendingCount': len(self._pending),
            }
        finally:
            # Only a new request or receipt proves further contact. A timeout,
            # cancellation or server-side wake is not another phone request.
            self._active_pulls = max(0, self._active_pulls - 1)

    async def handle_http_ack(self, msg):
        self._sync_pair_state()
        now = self._now()
        if not self._http_ack_limit.allow(now):
            raise web.HTTPTooManyRequests(
                text='通知确认过于频繁，请稍后重试。',
                headers={'Retry-After': str(self._http_ack_limit.retry_after(now))})
        raw_acks = msg.get('ackIds', [])
        raw_blocked = msg.get('blocked', [])
        if not isinstance(raw_acks, list) or len(raw_acks) > MAX_ACK_BATCH:
            raise web.HTTPBadRequest(text='无效的 ackIds 列表。')
        if not isinstance(raw_blocked, list) or len(raw_blocked) > MAX_ACK_BATCH:
            raise web.HTTPBadRequest(text='无效的 blocked 列表。')

        # Reject a malformed batch before removing any valid entries from
        # either the live queue or the tray's volatile copy.
        for item in raw_acks:
            if not isinstance(item, str) or not NOTICE_ID_RE.fullmatch(item):
                raise web.HTTPBadRequest(text='ackIds 包含无效的通知标识。')
        blocked = []
        for entry in raw_blocked:
            if not isinstance(entry, dict):
                raise web.HTTPBadRequest(text='blocked 项必须是对象。')
            nid = entry.get('id')
            reason = entry.get('reason')
            if not isinstance(nid, str) or not NOTICE_ID_RE.fullmatch(nid):
                raise web.HTTPBadRequest(text='blocked 包含无效的通知标识。')
            try:
                safe_reason = _sanitize_single_line(reason, 64, 'reason', required=True)
            except ValueError:
                raise web.HTTPBadRequest(text='无效的 blocked 原因。')
            blocked.append((nid, safe_reason))

        self._last_phone_poll_mono = now
        notif_enabled = msg.get('notificationsEnabled')
        if isinstance(notif_enabled, bool):
            self._phone_notifications_enabled = notif_enabled
            if not notif_enabled and self.fallback:
                self.fallback.sync(False, False)

        # The same monotonic cutoff wins whether or not a health query preceded this ACK.
        self._prune_expired(now)
        confirmed = []
        changed = False
        now_ms = int(time.time() * 1000)
        for item in raw_acks:
            rec = self._records.get(item)
            if rec is None:
                continue
            if rec.state == 'queued':
                rec.state = 'delivered'
                self._last_delivery_mono = now
                rec.confirmed_at_ms = now_ms
                rec.blocked_reason = ''
                self._pending.pop(item, None)
                changed = True
                rec.update_event.set()
            if rec.state == 'delivered':
                confirmed.append(item)

        for nid, safe_reason in blocked:
            rec = self._pending.get(nid)
            if rec is not None and rec.state == 'queued':
                rec.blocked_reason = safe_reason
                rec.blocked_mono = now
                rec.last_sent_mono = now
                changed = True
                rec.update_event.set()

        if changed:
            self.save_pending()
        return {
            'confirmed': confirmed,
            'pendingCount': len(self._pending),
        }
