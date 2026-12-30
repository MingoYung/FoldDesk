"""Per-session audio. No new listeners, no persistent audio data and no default-device changes."""
import asyncio
import os
import subprocess
import sys
import time
from fractions import Fraction
from pathlib import Path

import av
from aiortc import MediaStreamTrack
from aiortc.mediastreams import MediaStreamError


class PcmTrack(MediaStreamTrack):
    kind = 'audio'

    def __init__(self, rate, packets=4):
        super().__init__()
        self.rate = rate
        self.buffers = asyncio.Queue(maxsize=packets)
        self.pos = 0

    def flush(self):
        while not self.buffers.empty():
            self.buffers.get_nowait()

    def put(self, packet):
        if self.readyState == 'live' and (isinstance(packet, av.AudioFrame) or len(packet) == self.rate // 25):
            if self.buffers.full():
                self.buffers.get_nowait()
            self.buffers.put_nowait(packet)

    def stop(self):
        super().stop()
        self.flush()
        self.buffers.put_nowait(None)

    async def recv(self):
        if self.readyState != 'live':
            raise MediaStreamError
        packet = await self.buffers.get()
        if packet is None:
            raise MediaStreamError
        if isinstance(packet, av.AudioFrame):
            return packet
        frame = av.AudioFrame(format='s16', layout='mono', samples=len(packet)//2)
        frame.planes[0].update(packet)
        frame.sample_rate = self.rate
        frame.pts = self.pos
        frame.time_base = Fraction(1, self.rate)
        self.pos += frame.samples
        return frame


class AudioRouter:
    def __init__(self, sink, notify, send=None):
        self.sink = sink
        self.notify = notify
        self.send = send
        self.track = PcmTrack(24000)
        self.mic = None
        self.mic_task = None
        self.last_frame = 0.0
        self.source = None
        self.reader = None
        self.mic_state = 'off' if sink else 'unavailable'
        self.watch = 'off'
        self.demand = False
        self.mode = 'pc'
        self.error = False
        self.closed = False
        self.work = {}
        self.goals = {'watch': None, 'play': None}
        self.revisions = {'watch': 0, 'play': 0}
        self.helper = (Path(sys.executable).with_name('FoldDeskAudio.exe') if getattr(sys, 'frozen', False)
                       else Path(__file__).resolve().with_name('FoldDeskAudio.exe'))

    def status(self):
        return dict(audioV=1, micDemand=self.demand, micWatch=self.watch,
                    microphone=self.mic_state,
                    micStalled=self.mic is not None and time.monotonic()-self.last_frame>2.6,
                    micLevel=self.sink.meter() if hasattr(self.sink,'meter') else -1,
                    outputMode=self.mode, outputError=self.error)

    def change(self, msg):
        output, watch = msg.get('output'), msg.get('watch')
        if type(watch) is not bool or output not in ('pc', 'both', 'phone') or self.closed:
            raise ValueError('请重新选择声音选项。')
        self._request('watch', 'watch' if watch and self.sink else None)
        self._request('play', None if output == 'pc' else output)
        self.notify()

    def _request(self, key, mode):
        if self.goals[key] == mode:
            return
        self.goals[key] = mode
        self.revisions[key] += 1
        if key == 'watch':
            self.watch, self.demand = 'starting' if mode else 'off', False
        else:
            self.track.flush()
            self.error = False
            self.mode = 'starting' if mode else 'pc'
        if key not in self.work:
            self.work[key] = asyncio.create_task(self._run(key))

    async def _run(self, key):
        try:
            while not self.closed and (mode := self.goals[key]):
                revision = self.revisions[key]
                try:
                    await self._pipe(key, mode, revision)
                except Exception:
                    pass
                if self.revisions[key] == revision and not self.closed:
                    self.goals[key] = None
                    if key == 'watch':
                        self.watch, self.demand = 'error', False
                    else:
                        self.track.flush()
                        self.mode, self.error = 'pc', True
                    self.notify()
                    break
                await asyncio.sleep(0.08)
        finally:
            self.work.pop(key, None)

    async def _launch(self, mode):
        args = ['--'+mode] + ([] if mode == 'watch' else [str(os.getpid())])
        return await asyncio.create_subprocess_exec(
            str(self.helper), *args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
            limit=16384)

    async def _pipe(self, key, mode, revision):
        proc = await self._launch(mode)
        def current():
            return not self.closed and self.revisions[key] == revision

        async def read():
            if mode == 'watch':
                while current():
                    flag = await asyncio.wait_for(proc.stdout.readexactly(1), 1.8)
                    if flag not in (b'\0', b'\1') or not current():
                        break
                    if self.watch != 'watching' or self.demand != bool(flag[0]):
                        self.watch, self.demand = 'watching', bool(flag[0])
                        self.notify()
            else:
                if await asyncio.wait_for(proc.stdout.readexactly(1), 4) != b'\1' or not current():
                    return
                self.mode = mode
                self.notify()
                while current():
                    packet = await proc.stdout.readexactly(960)
                    if current():
                        if self.send:
                            await self.send(packet)
                        else:
                            self.track.put(packet)

        reader = asyncio.create_task(read())
        try:
            ticks = 0
            while current() and not reader.done():
                if ticks % 10 == 0:
                    proc.stdin.write(b'\1')
                    await proc.stdin.drain()
                ticks += 1
                await asyncio.wait((reader,), timeout=0.1)
        finally:
            proc.stdin.close()
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)
            # Let the volume owner's finally block run. Keep draining its bounded output.
            try:
                await asyncio.wait_for(proc.communicate(), 4)
            except (asyncio.TimeoutError, OSError):
                if proc.returncode is None:
                    proc.kill()
                await proc.wait()

    def bind(self, track):
        # Keep a single receiver for the lifetime of the negotiated audio track.
        # Idle frames are discarded. Only the output queue belongs to one utterance.
        if track.kind == 'audio' and self.source is None and not self.closed:
            self.source = track
            self.reader = asyncio.create_task(self._read_track(track))

    async def _read_track(self, track):
        try:
            while not self.closed:
                self._frame(await track.recv())
        except MediaStreamError:
            pass
        finally:
            if not self.closed and self.mic is not None:
                self._stop_mic('error')
                self.notify()

    def _stop_mic(self, state):
        if self.mic is not None:
            self.mic.stop()
            self.mic = None
        self.mic_state = state

    def enable(self, enabled):
        if type(enabled) is not bool or self.closed or (enabled and not self.sink):
            raise ValueError('请检查电脑的虚拟麦克风。')
        if enabled and self.mic is None:
            if self.reader and (self.reader.done() or self.source.readyState != 'live'):
                raise ValueError('手机音轨已结束，请重新连接。')
            self.mic = PcmTrack(16000, packets=12)
            self.last_frame = time.monotonic()
            self.mic_state = 'starting'
            if self.mic_task is None or self.mic_task.done():
                self.mic_task = asyncio.create_task(self._consume())
        elif not enabled:
            # Also acknowledge shutdown after a failed open, when the old queue
            # has already been removed. An error belongs to that attempt only.
            self._stop_mic('off' if self.sink else 'unavailable')
        self.notify()

    async def _consume(self):
        # Never race two WASAPI opens, even on back-to-back stop/start commands.
        while not self.closed and self.mic is not None:
            mic = self.mic
            try:
                await self.sink.consume(mic)
            except Exception:
                pass  # Never expose an audio endpoint or driver error to a peer.
            finally:
                if self.mic is mic and not self.closed:
                    self._stop_mic('error')
                    self.notify()
                else:
                    mic.stop()

    def _frame(self, frame):
        if self.mic is not None and not self.closed:
            self.last_frame = time.monotonic()
            self.mic.put(frame)
            if self.mic_state != 'receiving':
                self.mic_state = 'receiving'
                self.notify()

    def receive(self, data):
        if len(data) == 641 and data[0] == 2:
            self._frame(data[1:])

    async def close(self):
        self.closed = True
        self.track.stop()
        self._stop_mic('off')
        tasks = list(self.work.values())
        if self.reader:
            self.reader.cancel()
            tasks.append(self.reader)
        if self.mic_task:
            tasks.append(self.mic_task)
        await asyncio.gather(*tasks, return_exceptions=True)
