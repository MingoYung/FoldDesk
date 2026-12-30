"""One consented local file per connected phone. Nothing is served by name or HTTP."""
import asyncio
import base64
from contextlib import asynccontextmanager
import hashlib
import inspect
from pathlib import Path
import secrets
import struct
import subprocess
import sys
import time

LIMIT = 512 * 1024 * 1024
CHUNK = 4608
WINDOW = 8


class Choice:
    """The ordinary-user picker owns the open handle. This side never receives a path."""
    def __init__(self, proc):
        self.proc = proc
        self.accepted = False
        self.offered = False

    async def read(self, amount, eof=False):
        async with asyncio.timeout(20):
            if not self.accepted:
                # Reached only after the paired receiver accepted this exact offer.
                self.proc.stdin.write(b'Y')
                await self.proc.stdin.drain()
                self.accepted = True
            if not eof:
                return await self.proc.stdout.readexactly(amount)
            if await self.proc.stdout.read(1) or await self.proc.wait():
                raise ValueError()
            return b''

    async def close(self):
        proc = self.proc
        proc.stdin.close()
        if self.offered and not self.accepted and proc.returncode is None:
            # On rejection EOF closes the selected handle cleanly without reading.
            try:
                await asyncio.wait_for(proc.wait(), .7)
            except TimeoutError:
                pass
        if proc.returncode is None:
            try:
                proc.kill()  # Windows job also owns an optional restricted helper.
            except ProcessLookupError:
                pass
        # Unblock a paused asyncio pipe if the phone cancelled in mid-window.
        async with asyncio.timeout(5):
            while await proc.stdout.read(65536):
                pass
            await proc.wait()


async def request_choice(exe):
    proc = await asyncio.create_subprocess_exec(
        str(exe), '--send-to-phone', cwd=exe.parent, stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW)
    choice = Choice(proc)
    try:
        async with asyncio.timeout(90):
            first = await proc.stdout.read(1)
            if not first:
                if await proc.wait():
                    raise ValueError()
                await choice.close()
                return None
            header = first + await proc.stdout.readexactly(13)
            magic, length, size = struct.unpack('<4sHQ', header)
            if magic!=b'FDP1' or not 0<length<=220 or size>LIMIT:
                raise ValueError()
            name = (await proc.stdout.readexactly(length)).decode('utf-8')
            if name in ('','.','..') or any(ord(c)<32 or c in '/\\:' for c in name):
                raise ValueError()
            choice.offered = True
            return choice, name, size
    except BaseException:
        await choice.close()
        raise


async def pick():
    if not getattr(sys, 'frozen', False):
        raise ValueError()
    return await request_choice(Path(sys.executable).with_name('Fold Desk.exe'))


@asynccontextmanager
async def read_choice(file):
    if isinstance(file, Choice):
        try:
            yield file.read
        finally:
            await file.close()
    else:
        # Local in-memory media sources (including loopback regression fixtures).
        async def read(amount, eof=False):
            return await asyncio.to_thread(file.read, amount)
        with file:
            yield read


class Outbox:
    def __init__(self, send, picker=pick):
        self.send = send
        self.pick = picker
        self.job = None
        self.closed = False
        self.stage = ''
        self.receipt = None
        self.not_before = 0
        self.key = None
        self.answers = asyncio.Queue(maxsize=1)

    def command(self, msg):
        if self.closed:
            return
        if msg.get('op') == 'open':
            if not self.job or self.job.done():
                self.stage = 'choosing'
                self.receipt = None
                self.job = asyncio.create_task(self.run())
        elif self.receipt and msg.get('id') == self.receipt and msg.get('op') in ('saved','cancel'):
            self.stage = 'saved' if msg['op']=='saved' else 'error'
            self.receipt = None
        elif self.job and self.key and msg.get('id') == self.key:
            if msg.get('op') == 'cancel':
                self.job.cancel()
            elif (msg.get('op') == 'next' and self.stage in ('confirming', 'sending')
                  and not self.answers.full()):
                self.answers.put_nowait(msg.get('at'))

    async def emit(self, op, **fields):
        if self.closed:
            raise asyncio.CancelledError()
        if op == 'end':
            self.receipt = self.key
        self.stage = {'offer':'confirming','part':'sending','end':'sent','cancel':'cancelled'}.get(op,op)
        result = self.send(dict(type='download', op=op, id=self.key, **fields))
        if inspect.isawaitable(result):
            await result

    async def run(self):
        self.key = secrets.token_hex(16)
        self.answers = asyncio.Queue(maxsize=1)
        try:
            await self.emit('choosing')
            # Keep the picker rate limit but do not lose a user's second click.
            wait = self.not_before - time.monotonic()
            if wait>0:
                await asyncio.sleep(wait)
            self.not_before = time.monotonic()+2
            selected = await self.pick()
            if selected is None:
                await self.emit('cancel')
                return
            file, name, size = selected
            async with read_choice(file) as read:
                if size < 0 or size > LIMIT or len(name.encode('utf-8')) > 220:
                    raise ValueError()
                await self.emit('offer', name=name, size=size)
                digest = hashlib.sha256()
                sent = 0
                while True:
                    offset = await asyncio.wait_for(self.answers.get(), 90 if sent == 0 else 30)
                    if type(offset) is not int or sent != offset:
                        raise ValueError()
                    if sent == size:
                        if await read(1, eof=True):
                            raise ValueError()
                        await self.emit('end', sha=digest.hexdigest(), size=size)
                        return
                    count = min(CHUNK * WINDOW, size - sent)
                    batch = await read(count)
                    if len(batch) != count:
                        raise ValueError()
                    for i in range(WINDOW):
                        data = batch[i*CHUNK:(i+1)*CHUNK]
                        digest.update(data)
                        await self.emit('part', at=sent, data=base64.b64encode(data).decode('ascii'),
                                        wait=i == WINDOW-1 or sent+len(data)==size)
                        sent += len(data)
                        if sent == size:
                            break
                        await asyncio.sleep(0)
        except asyncio.CancelledError:
            self.stage = 'cancelled'
            raise
        except Exception:
            self.receipt = None
            try:
                await self.emit('error')
            except Exception:
                pass
        finally:
            self.key = None
            self.job = None

    def suspend(self):
        self.receipt = None
        if self.job and not self.job.done():
            self.stage = 'cancelled'
            self.job.cancel()

    async def close(self):
        self.closed = True
        task = self.job
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
