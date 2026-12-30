"""Volatile tray-owned handoff for pending, paired notifications only.

The tray keeps one non-file-backed Windows section alive across worker restarts.
Only the worker reads or writes it. The private stdio protocol and the UI never
receive the data. This is deliberately NOT a disk journal or vendor retry queue.
"""
import hashlib
import json
import math
import mmap
import os
import re
import struct
import time
import zlib

CAPACITY = 1 << 20
SLOT = (CAPACITY - 8) // 2
FRAME = struct.Struct('<II')  # length + framing checksum, independent of DPAPI
REASONS = {'tray_start', 'worker_exit', 'address_changed', 'address_lost',
           'settings_changed', 'start_failed'}
# Only copy explicitly reviewable fields. In particular no tokens, active
# transport, media, credentials, phone liveness or provider work is resumed.
FIELDS = ('notice_id', 'seq', 'event', 'title', 'body', 'task_id', 'stage',
          'progress', 'source', 'idempotency_key', 'payload_hash', 'created_at_ms',
          'expires_at_ms', 'created_mono', 'expires_mono', 'session_code',
          'session_title', 'attempts', 'last_sent_mono', 'blocked_reason',
          'blocked_mono', 'vendor_attempted', 'vendor_attempts', 'vendor_accepted')


def attach(hub):
    scope = os.environ.pop('FOLDDESK_TRAY_BUFFER', '')
    reason = os.environ.pop('FOLDDESK_TRAY_REASON', '')
    code = os.environ.pop('FOLDDESK_TRAY_EXIT', '')
    if not scope:
        return
    memory = TrayMemory(hub, scope)
    hub.memory = memory
    if reason in REASONS:
        memory.reason = reason
        if reason == 'worker_exit' and re.fullmatch(r'-?\d{1,10}', code):
            value = int(code)
            if -(1 << 31) <= value < (1 << 31):
                memory.exit_code = value
    memory.start()


class TrayMemory:
    def __init__(self, hub, scope):
        self.hub = hub
        self.scope = scope
        self.region = None
        self.fault = False
        self.reason = 'unknown'
        self.exit_code = None
        self.recovered = 0

    def diagnostics(self):
        return dict(workerReason=self.reason, previousWorkerExit=self.exit_code,
                    recoveredPending=self.recovered, noticeBufferFault=self.fault)

    def start(self):
        try:
            if not re.fullmatch('[0-9a-f]{32}', self.scope):
                raise ValueError()
            self.region = mmap.mmap(-1, CAPACITY, tagname='Local\\FoldDesk.Pending.' + self.scope)
            if not self.hub._pair_hash:
                self.clear()
            elif self.region[0]:
                self.restore()
            else:
                self.save()
        except Exception:
            self.fault = True
            self.clear()

    def close(self):
        if self.region is not None:
            self.region.close()
            self.region = None

    def clear(self):
        self.recovered = 0
        if self.region is not None:
            self.region[0] = 0
            self.region[:] = bytes(CAPACITY)

    def owner(self):
        return hashlib.sha256((self.scope+'|'+self.hub._pair_hash).encode()).hexdigest()

    def save(self):
        if self.region is None:
            return
        h = self.hub
        try:
            if not h._pair_hash:
                self.clear()
                return
            from direct_identity import protect
            payload = dict(v=1, owner=self.owner(), epoch=h._epoch, seq=h._seq,
                           items=[[getattr(r, k) for k in FIELDS] for r in h._pending.values()])
            raw = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
            if len(raw) > SLOT:
                raise ValueError()
            # A queue repeats field values and labels. Bound the CPU cost on
            # the media event loop without changing network data or TTLs.
            sealed = protect(zlib.compress(raw, 1))
            if len(sealed) + FRAME.size > SLOT:
                raise ValueError()
            # Finish the inactive slot before publishing it. An abrupt worker
            # exit cannot make a half-written frame the current one.
            old = self.region[0]
            slot = 2 if old == 1 else 1
            off = 8 + (slot - 1) * SLOT
            frame = FRAME.pack(len(sealed), zlib.crc32(sealed)) + sealed
            self.region[off:off+len(frame)] = frame
            self.region[0] = slot
            if old in (1, 2):
                prev = 8 + (old - 1) * SLOT
                length = min(SLOT, FRAME.size + FRAME.unpack_from(self.region, prev)[0])
                self.region[prev:prev+length] = bytes(length)
        except Exception:
            # Never fall back to a superseded queue after ACK, filter or revoke.
            self.fault = True
            self.clear()

    def restore(self):
        from direct_identity import protect
        from harness_notice import (NoticeRecord, MAX_PENDING_NOTICES, MAX_TTL_SECONDS,
                                    MIN_TTL_SECONDS, NOTICE_ID_RE, VALID_EVENTS)
        slot = self.region[0]
        if slot not in (1, 2):
            raise ValueError()
        off = 8 + (slot - 1) * SLOT
        size, checksum = FRAME.unpack_from(self.region, off)
        if not 0 < size <= SLOT - FRAME.size:
            raise ValueError()
        sealed = self.region[off+FRAME.size:off+FRAME.size+size]
        if zlib.crc32(sealed) != checksum:
            raise ValueError()
        codec = zlib.decompressobj()
        raw = codec.decompress(protect(sealed, decrypt=True), SLOT + 1)
        if not codec.eof or codec.unused_data or len(raw) > SLOT:
            raise ValueError()
        data = json.loads(raw)
        if data['owner'] != self.owner():
            self.clear()
            return
        items, epoch, seq = data['items'], data['epoch'], data['seq']
        if (data['v'] != 1 or not isinstance(items, list) or len(items) > MAX_PENDING_NOTICES
                or not re.fullmatch(r'[A-Za-z0-9_-]{16}', epoch) or type(seq) is not int or seq < 0):
            raise ValueError()
        h = self.hub
        # Both workers run on this Windows boot. No suspend, clock adjustment
        # or restart may extend the earlier of the two original deadlines.
        now, wall = h._now(), int(time.time() * 1000)
        restored, keys = {}, {}
        previous = 0
        for row in items:
            r = NoticeRecord(epoch=epoch, **dict(zip(FIELDS, row, strict=True)))
            if (r.event not in VALID_EVENTS or not NOTICE_ID_RE.fullmatch(r.notice_id)
                    or r.notice_id in restored or type(r.seq) is not int or not previous < r.seq <= seq
                    or not all(map(math.isfinite, (r.created_mono, r.expires_mono)))
                    or not MIN_TTL_SECONDS*1000 <= r.expires_at_ms - r.created_at_ms <= MAX_TTL_SECONDS*1000
                    or not 0 < r.expires_mono - r.created_mono <= MAX_TTL_SECONDS + .001):
                raise ValueError()
            previous = r.seq
            if not (r.created_mono <= now < r.expires_mono and r.created_at_ms <= wall < r.expires_at_ms):
                continue
            r.expires_mono = min(r.expires_mono, now + (r.expires_at_ms-wall)/1000)
            if r.idempotency_key:
                if r.idempotency_key in keys:
                    raise ValueError()
                keys[r.idempotency_key] = r.notice_id
            r.vendor_skip = 'worker_restarted'
            restored[r.notice_id] = r
        if h._records or h._pending or h._dedup:
            raise ValueError()
        # Keep Android's duplicate suppression within exactly this tray + pair.
        # The independent health hostEpoch still changes with the process.
        h._epoch, h._seq = epoch, seq
        h._pending.update(restored)
        h._records.update(restored)
        h._dedup.update(keys)
        self.recovered = len(restored)
        if len(restored) != len(items):
            self.save()
