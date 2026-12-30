"""Play the consenting phone's decoded audio into an explicitly selected Windows virtual cable."""
from __future__ import annotations

import asyncio
import re
import threading
import time
from collections import Counter


class MicrophoneError(RuntimeError):
    """An actionable virtual microphone setup or stream failure."""


def _sounddevice():
    try:
        import sounddevice
    except (ImportError, OSError) as exc:
        raise MicrophoneError("缺少 Windows 音频组件 sounddevice 或 PortAudio，请检查电脑端安装。") from exc
    return sounddevice


def _is_cable(name):
    # Use the WASAPI render direction as well as the driver product name. Renamed / ambiguous
    # endpoints are deliberately excluded rather than falling back to the system's speakers.
    return bool(re.search(r"\(VB-Audio [^()]*Cable[^()]*\)\s*$", name, re.IGNORECASE)
                or re.search(r"\(Virtual Audio Cable\)\s*$", name, re.IGNORECASE))


def _outputs(sd):
    try:
        apis = sd.query_hostapis()
        wasapi = {index for index, api in enumerate(apis) if api["name"] == "Windows WASAPI"}
        if not wasapi:
            raise MicrophoneError("当前音频环境没有 Windows WASAPI。")
        return [(index, device) for index, device in enumerate(sd.query_devices())
                if device["hostapi"] in wasapi and device["max_output_channels"] > 0
                and _is_cable(device["name"])]
    except sd.PortAudioError as exc:
        raise MicrophoneError(f"无法枚举 Windows 音频端点：{exc}") from exc


def list_virtual_outputs() -> list[str]:
    """List unambiguous eligible playback names. This never opens a device."""
    counts = Counter(dev["name"] for _, dev in _outputs(_sounddevice()))
    return sorted(name for name, count in counts.items() if count == 1)


def _selected(sd, name):
    matches = [(index, dev) for index, dev in _outputs(sd) if dev["name"] == name]
    if len(matches) != 1:
        raise MicrophoneError("所选虚拟线播放端不存在或同名。请重新枚举并选择唯一的完整设备名。")
    return matches[0]


class _AudioBuffer:
    """Bounded PCM ring. The PortAudio callback never waits for the network thread."""
    def __init__(self, capacity, prime=0):
        self.prime = prime
        self.priming = bool(prime)
        self.wait_start = None
        self.underflows = 0
        self.data = memoryview(bytearray(capacity))
        self.silence = memoryview(bytes(capacity))
        self.lock = threading.Lock()
        self.head = 0
        self.size = 0
        self.dropped = 0

    def push(self, pcm):
        src = memoryview(pcm).cast("B")
        limit = len(self.data)
        with self.lock:
            if len(src) > limit:
                self.dropped += len(src) - limit
                src = src[-limit:]
            discard = max(0, self.size + len(src) - limit)
            self.dropped += discard
            self.head = (self.head + discard) % limit
            self.size -= discard
            if self.priming and self.wait_start is None:
                self.wait_start = time.monotonic()
            tail = (self.head + self.size) % limit
            first = min(len(src), limit - tail)
            self.data[tail:tail + first] = src[:first]
            self.data[:len(src) - first] = src[first:]
            self.size += len(src)

    def fill(self, outdata):
        out = memoryview(outdata).cast("B")
        count = 0
        if self.lock.acquire(blocking=False):
            try:
                # Hold the first small burst until we have a short playout reserve.
                # A lone final packet must not be retained indefinitely.
                if self.priming and self.size and (
                        self.size >= self.prime or time.monotonic() - self.wait_start >= 0.065):
                    self.priming = False
                count = 0 if self.priming else min(len(out), self.size)
                if self.prime and not self.priming and count < len(out):
                    self.underflows += 1
                    self.priming = True
                    self.wait_start = None
                first = min(count, len(self.data) - self.head)
                out[:first] = self.data[self.head:self.head + first]
                out[first:count] = self.data[:count - first]
                self.head = (self.head + count) % len(self.data)
                self.size -= count
            finally:
                self.lock.release()
        while count < len(out):
            n = min(len(out) - count, len(self.silence))
            out[count:count + n] = self.silence[:n]
            count += n

    def clear(self):
        with self.lock:
            self.data[:] = self.silence
            self.priming = bool(self.prime)
            self.wait_start = None
            self.size = 0
            self.head = 0


async def _receive(track, buffer, output_rate, channels):
    from aiortc.mediastreams import MediaStreamError
    from av import AudioResampler

    resampler = None
    input_format = None
    while True:
        try:
            frame = await track.recv()
        except MediaStreamError:
            return
        spec = (frame.format.name, frame.layout.name, frame.sample_rate)
        if input_format != spec:
            # Rebuild on source format changes instead of passing incompatible frames to FFmpeg.
            resampler = AudioResampler(format="s16", layout="stereo" if channels == 2 else "mono",
                                       rate=output_rate)
            input_format = spec
        for converted in resampler.resample(frame):
            size = converted.samples * channels * 2
            # PyAV planes may include alignment padding beyond the valid samples.
            buffer.push(memoryview(converted.planes[0]).cast("B")[:size])


class VirtualCableSink:
    """Reusable WASAPI shared-mode destination for one active incoming audio track."""
    def __init__(self, selected_name: str):
        self._sd = _sounddevice()
        _selected(self._sd, selected_name)
        self.name = selected_name
        self._busy = threading.Lock()
        self._sample = (0.0,0)

    def meter(self):
        at, peak = self._sample
        return peak if time.monotonic()-at < 1.25 else -1

    def _render(self, buffer, output):
        buffer.fill(output)
        # Decimated, transient scalar only. Do not retain samples or touch the physical microphone.
        out = memoryview(output).cast("B").cast("h")
        level = min(100, max((abs(v) for v in out[::16]), default=0)*100//8192)
        now = time.monotonic()
        previous, peak = self._sample
        if now-previous > .8 or level > peak:
            self._sample = (now,level)

    async def consume(self, track):
        """Receive until the track ends, or until the owning session cancels this coroutine."""
        if getattr(track, "kind", None) != "audio":
            raise MicrophoneError("手机上行媒体不是音频轨道。")
        if not self._busy.acquire(blocking=False):
            raise MicrophoneError("所选虚拟线正在接收另一条手机音轨。")
        stream = None
        reader = None
        buffer = None
        loop = asyncio.get_running_loop()
        device_stopped = loop.create_future()

        def report_stop():
            if not device_stopped.done():
                device_stopped.set_result(None)

        def stream_finished():
            loop.call_soon_threadsafe(report_stop)

        try:
            index, dev = _selected(self._sd, self.name)
            rate = int(round(dev["default_samplerate"]))
            channels = min(2, int(dev["max_output_channels"]))
            if rate <= 0:
                raise MicrophoneError("虚拟线未提供有效的采样率。")
            # 50 ms of reserve, at most 260 ms even on a very late burst. Keep
            # complete interleaved frames and reset at each consent boundary.
            buffer = _AudioBuffer(round(rate * 0.260) * channels * 2,
                                  prime=round(rate * 0.050) * channels * 2)
            stream = self._sd.RawOutputStream(
                device=index, channels=channels, samplerate=rate, dtype="int16", blocksize=0, latency=0.030,
                extra_settings=self._sd.WasapiSettings(exclusive=False, auto_convert=True),
                callback=lambda output, frames, timing, status: self._render(buffer,output),
                finished_callback=stream_finished,
            )
            stream.start()
            reader = asyncio.create_task(_receive(track, buffer, rate, channels))
            while True:
                done, _ = await asyncio.wait((reader, device_stopped), timeout=0.75,
                                             return_when=asyncio.FIRST_COMPLETED)
                if device_stopped in done or not stream.active:
                    raise MicrophoneError("虚拟线已停止输出，请检查设备并重新打开手机麦克风。")
                if reader in done:
                    await reader
                    break
        except MicrophoneError:
            raise
        except Exception as exc:
            raise MicrophoneError(f"手机音频送入虚拟线失败：{exc}") from exc
        finally:
            device_stopped.cancel()
            try:
                if reader is not None:
                    reader.cancel()
                if stream is not None:
                    try:
                        stream.abort(ignore_errors=True)
                    finally:
                        stream.close(ignore_errors=True)
                if buffer is not None:
                    buffer.clear()
                if reader is not None:
                    await asyncio.gather(reader, return_exceptions=True)
            finally:
                self._sample = (0.0,0)
                self._busy.release()
