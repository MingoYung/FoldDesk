"""Synthetic audio only. No operating-system streams or microphones are opened."""
import asyncio
import math
import struct
import sys
from array import array
from fractions import Fraction
from pathlib import Path
from unittest.mock import patch

import av
from aiortc.mediastreams import MediaStreamError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "host"))
import microphone as mic

NAME = "CABLE Input (VB-Audio Virtual Cable)"


def device(name, api=0, outputs=2, rate=48000):
    return dict(name=name, hostapi=api, max_output_channels=outputs, default_samplerate=rate)


class MockStream:
    def __init__(self, options):
        self.options = options
        self.aborted = self.closed = self.active = False

    def start(self):
        self.active = True

    def abort(self, ignore_errors=True):
        self.active = False
        self.aborted = True
        self.options["finished_callback"]()

    def close(self, ignore_errors=True):
        self.closed = True

    def pull(self, length):
        data = bytearray([255]) * (length * self.options["channels"] * 2)
        self.options["callback"](data, length, None, None)
        return list(struct.unpack("<" + "h" * (len(data)//2), data))


class MockSD:
    class PortAudioError(Exception):
        pass
    def __init__(self):
        self.devices = [device("System Speaker"), device(NAME), device(NAME,1), device(NAME,0,0)]
        self.streams = []

    def query_hostapis(self):
        return [{"name":"Windows WASAPI"}, {"name":"MME"}]

    def query_devices(self):
        return self.devices

    def WasapiSettings(self, **kwargs):
        return kwargs

    def RawOutputStream(self, **kwargs):
        assert kwargs["device"] == 1 and kwargs["dtype"] == "int16"
        assert kwargs["extra_settings"] == {"exclusive":False,"auto_convert":True}
        stream = MockStream(kwargs)
        self.streams.append(stream)
        return stream


class Track:
    kind = "audio"

    def __init__(self):
        self.queue = asyncio.Queue()

    async def recv(self):
        value = await self.queue.get()
        if value is None:
            raise MediaStreamError
        return value


def tone(rate, channels, fmt, freq=800):
    count = rate // 50
    data = av.AudioFrame(format=fmt, layout="mono" if channels==1 else "stereo", samples=count)
    data.sample_rate = rate
    data.time_base = Fraction(1, rate)
    data.pts = 0
    for plane_no, plane in enumerate(data.planes):
        # Opposite polarity on two *planar* channels makes routing distinguishable.
        vals = [math.sin(2*math.pi*freq*i/rate) * (.4 if plane_no == 0 else -.2) for i in range(count)]
        payload = array("f", vals).tobytes()
        plane.update(payload.ljust(plane.buffer_size,b"\0"))
    return data


async def settled():
    for _ in range(5):
        await asyncio.sleep(0)


async def stream_tests():
    sd = MockSD()
    with patch.object(mic, "_sounddevice", return_value=sd):
        assert mic.list_virtual_outputs() == [NAME]
        for invalid in ["", "System Speaker", "CABLE"]:
            try:
                mic.VirtualCableSink(invalid)
            except mic.MicrophoneError:
                pass
            else:
                raise AssertionError("An unapproved render device was selected")
        sd.devices.append(device(NAME))
        assert mic.list_virtual_outputs() == []
        sd.devices.pop()
        sink = mic.VirtualCableSink(NAME)
        track = Track()
        assert not sd.streams
        task = asyncio.create_task(sink.consume(track))
        await settled()
        stream = sd.streams[-1]
        assert stream.active
        try:
            await sink.consume(Track())
        except mic.MicrophoneError:
            pass
        else:
            raise AssertionError("Concurrent input was accepted")
        await track.queue.put(tone(16000,1,"fltp"))
        await settled()
        assert not any(stream.pull(480)), "short burst should prime, not play immediately"
        await asyncio.sleep(0.075)
        stereo = stream.pull(960)
        left = stereo[::2]
        assert left == stereo[1::2]
        assert 5000 < max(left) < 16000
        upcross = sum(a <= 0 < b for a,b in zip(left,left[1:]))
        assert 14 <= upcross <= 17, upcross
        assert all(s==0 for s in stream.pull(4800))
        # Change source rate and channels on the same live sink; signed PCM is interleaved.
        await track.queue.put(tone(48000,2,"fltp"))
        await settled()
        await asyncio.sleep(0.075)
        packed = stream.pull(960)
        assert max(packed[::2]) > 12000 and max(packed[1::2]) < 7100
        assert packed[30] > 12500 and packed[31] < -6100
        await track.queue.put(tone(48000,2,"fltp"))
        await settled()
        task.cancel()
        result, = await asyncio.gather(task,return_exceptions=True)
        assert isinstance(result,asyncio.CancelledError)
        assert stream.aborted and stream.closed and not any(stream.pull(960))
        # A different virtual cable mix format accepts downmixed, resampled mono.
        sd.devices[1].update(max_output_channels=1,default_samplerate=44100)
        track = Track()
        task = asyncio.create_task(sink.consume(track))
        await settled()
        stream = sd.streams[-1]
        assert stream.options["channels"] == 1 and stream.options["samplerate"] == 44100
        await track.queue.put(tone(48000,2,"fltp"))
        await settled()
        await asyncio.sleep(0.075)
        mono = stream.pull(882)
        assert 1500 < max(mono) < 9000
        await track.queue.put(None)
        await asyncio.wait_for(task,1)
        assert stream.aborted and stream.closed
        # A device stopping while no RTP arrives must report an error promptly.
        track = Track()
        task = asyncio.create_task(sink.consume(track))
        await settled()
        stream = sd.streams[-1]
        stream.active = False
        assert stream.options["finished_callback"]() is None
        try:
            await asyncio.wait_for(task,.5)
        except mic.MicrophoneError as exc:
            assert "停止" in str(exc)
        else:
            raise AssertionError("No device failure reported")
        assert stream.closed
        sd.devices[1] = device("System Speaker")
        try:
            await sink.consume(Track())
        except mic.MicrophoneError:
            pass
        else:
            raise AssertionError("Changed device silently reopened")
        print("PASS real PyAV",av.__version__,"16k mono -> 48k stereo,",upcross,
              "positive crossings/20ms; 48k planar stereo -> 44.1k mono",
              "and format change; disconnect/cancel, track end, device failure and exclusive ownership")


def ring_tests():
    b=mic._AudioBuffer(8)
    b.push(bytes([1,2,3,4,5,6]))
    first=bytearray(2)
    b.fill(first)
    assert first==bytes([1,2])
    b.push(bytes([7,8,9,10,11,12]))
    result=bytearray(12)
    b.fill(result)
    assert result==bytes([5,6,7,8,9,10,11,12,0,0,0,0]) and b.dropped==2
    b.push(bytes(range(100)))
    result=bytearray(8)
    b.fill(result)
    assert result==bytes(range(92,100)) and b.dropped==94
    b.push(bytes([23]*8))
    with b.lock:
        full=bytearray([99]*20)
        b.fill(full)
        assert not any(full)
    b.clear()
    assert b.size==0 and not any(b.data)
    print("PASS bounded buffer: wrapping, dropping oldest, oversized input, zero-fill on underflow/lock contention and clearing")


ring_tests()
asyncio.run(stream_tests())
