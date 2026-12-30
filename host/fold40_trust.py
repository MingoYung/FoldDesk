"""One approved process lifetime. No ambient proxy, discovery of other endpoints or TOFU."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import sys

LOOPBACK = '127.0.0.1'
PORT = 28797
PEER = (LOOPBACK, PORT)
RECORD = 'fold.trust.json'
# Pairs are pinned in the reviewed host source, never imported from the runtime directory.
# An unprovisioned candidate must not open even a local proxy socket.
APPROVED = frozenset()  # Public build: no host-specific proxy is trusted.


def require(ok):
    if not ok:
        raise OSError("Dedicated signaling authorization unavailable")


def _unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def approve(data):
    require(isinstance(data, bytes) and 0 < len(data) <= 1024)
    try:
        value = json.loads(data.decode('utf-8'), object_pairs_hook=_unique)
    except (UnicodeError, ValueError, RecursionError):
        raise OSError("Dedicated signaling authorization unavailable") from None
    require(type(value) is dict and set(value) == {
        'schema', 'mode', 'pid', 'createdFileTime', 'exeSha256', 'configSha256'})
    require(type(value['schema']) is int and value['schema'] == 1 and value['mode'] == 'fold40')
    pid, start = value['pid'], value['createdFileTime']
    require(type(pid) is int and 4 < pid < 2**32 and pid != os.getpid())
    require(type(start) is str and re.fullmatch('[1-9][0-9]{0,18}', start) and int(start) < 2**63)
    hashes = value['exeSha256'], value['configSha256']
    require(all(type(h) is str and re.fullmatch('[0-9a-fA-F]{64}', h) for h in hashes))
    pair = tuple(h.upper() for h in hashes)
    require(pair in APPROVED)
    return pid, int(start), pair


class Grant:
    def __init__(self, scope):
        self.scope = scope
        self.valid = False
        try:
            raw, self.generation = scope.record()
            self.pid, stamp, pair = approve(raw)
            self.marker = hashlib.sha256(raw).digest()
            scope.bind(self.pid, stamp, pair)
            self.valid = True
            self.check()
            self.owner()
        except BaseException:
            self.close()
            raise

    def check(self):
        try:
            require(self.valid and self.scope.alive())
            raw, generation = self.scope.record()
            require(self.generation == generation and self.marker == hashlib.sha256(raw).digest())
        except BaseException:
            self.valid = False
            raise

    def owner(self, sock=None):
        try:
            self.check()
            port = None
            if sock is not None:
                ip, port = sock.getsockname()
                require(ip == LOOPBACK and 0 < port < 65536 and port != PORT and sock.getpeername() == PEER)
            self.scope.owner(port)
            self.check()
        except BaseException:
            self.valid = False
            raise

    def close(self):
        self.valid = False
        self.scope.close()


def _acquire():
    require(sys.platform == 'win32' and APPROVED)
    from fold40_win import WindowsScope
    return Grant(WindowsScope())


async def acquire():
    # Large binaries are hashed off the event loop. A late result is never used after cancellation.
    work = asyncio.create_task(asyncio.to_thread(_acquire))

    def discard(future):
        if not future.cancelled() and future.exception() is None:
            future.result().close()

    try:
        async with asyncio.timeout(8):
            return await asyncio.shield(work)
    except BaseException:
        work.add_done_callback(discard)
        raise
