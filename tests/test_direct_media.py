"""Synthetic Windows WebRTC regression. Both peers bind loopback, and input/audio are fakes."""
import asyncio
import json
import socket
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import av
import numpy as np
from aiortc import (AudioStreamTrack, RTCBundlePolicy, RTCConfiguration, RTCPeerConnection,
                    RTCRtpReceiver, RTCSessionDescription, VideoStreamTrack)

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "host"))
from direct_media import DirectSession, DesktopEncoder, bind_gatherer, direct_offer


class Motion(VideoStreamTrack):
    def __init__(self):
        super().__init__()
        self.n = 0
        self.random = np.random.default_rng(82973)
        self.background = self.random.integers(0, 256, (128, 224, 3), dtype=np.uint8)

    async def recv(self):
        pts, tb = await self.next_timestamp()
        self.n += 1
        base = np.roll(self.background, (self.n % 128, (self.n * 3) % 224), axis=(0, 1)).copy()
        # An animated panel changes every frame over a scrolling textured desktop.
        base[18:92, 42:160] = self.random.integers(0, 256, (74, 118, 3), dtype=np.uint8)
        frame = av.VideoFrame.from_ndarray(base, format="rgb24").reformat(width=896, height=512)
        frame.pts, frame.time_base = pts, tb
        return frame


class FakeInput:
    def __init__(self):
        self.events = []
    def key(self, key, down):
        self.events.append(("key", key, down))
    def button(self, button, down):
        self.events.append(("button", button, down))
    def pointer(self, x, y):
        self.events.append(("pointer", x, y))
    def pointer_delta(self, dx, dy):
        self.events.append(("pointerDelta", dx, dy))
    def wheel(self, delta):
        self.events.append(("wheel", delta))

    def text(self, text):
        self.events.append(('text', text))


class FakeAudio:
    def __init__(self):
        self.count = self.opens = self.closes = 0
    async def consume(self, track):
        self.opens += 1
        try:
            while True:
                frame = await track.recv()
                assert isinstance(frame, av.AudioFrame) and track.kind == "audio"
                self.count += 1
        finally:
            self.closes += 1


async def wait_for(check, timeout=8):
    async with asyncio.timeout(timeout):
        while not check():
            await asyncio.sleep(.05)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


async def verify_auto_rate():
    # The receiver continues sending RTCP during a live session. Use a separate
    # real libvpx encoder for deterministic, synthetic feedback between frames.
    enc=DesktopEncoder(0)
    motion=Motion()
    try:
        async def applied(rate):
            async with asyncio.timeout(3):
                while True:
                    payloads,_=await asyncio.to_thread(enc.encode,await motion.recv())
                    if payloads:
                        assert enc.codec.bit_rate==rate,(enc.codec.bit_rate,rate)
                        return
        await applied(2400000)
        enc.target_bitrate=730000
        await applied(730000)
        # An intervening report should win, even if a sample never observes
        # the first estimate. This used to race the live peer in this test.
        enc.target_bitrate=2900000
        enc.target_bitrate=1719920
        await applied(1719920)
        print("OK: automatic VP8 applies 730 kbps and honors the latest feedback between frames",flush=True)
    finally:
        motion.stop()
        enc.retire()
    assert enc.codec is None


async def main():
    sink = FakeAudio()
    device = FakeInput()
    modes = []
    port = free_port()
    video = Motion()
    session = DirectSession(bind_ip="127.0.0.1", media_port=port, video_source=video,
                            input_device=device, audio_sink=sink, on_bitrate=modes.append)
    phone = RTCPeerConnection(RTCConfiguration(iceServers=[], bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
    phone.addTransceiver("video", direction="recvonly")
    phone.addTransceiver(AudioStreamTrack(), direction="sendonly")
    control = phone.createDataChannel("control")
    replies = []
    control.on("message", lambda raw: replies.append(json.loads(raw)))
    tracks = []
    phone.on("track", tracks.append)
    bind_gatherer(phone.sctp.transport.transport.iceGatherer, "127.0.0.1", 0, None, None)
    def cmd(kind, **fields):
        control.send(json.dumps(dict(type=kind, **fields)))
    try:
        await phone.setLocalDescription(await phone.createOffer())
        offer = phone.localDescription.sdp
        if "--mdns" in sys.argv:
            offer = offer.replace(" 127.0.0.1 ", " handset-privacy.local ")
        try:
            direct_offer(offer.replace(" typ host", " typ relay"))
            raise AssertionError("relay candidate accepted")
        except ValueError:
            pass
        answer = await session.answer(offer)
        assert "VP8/90000" in answer and "H264/90000" not in answer
        advertised = [ln.split() for ln in answer.splitlines() if ln.startswith("a=candidate:")]
        assert advertised and all(c[2:3]==["udp"] and c[4:8]==["127.0.0.1",str(port),"typ","host"] for c in advertised),advertised
        print("fixed host candidate", port, flush=True)
        await phone.setRemoteDescription(RTCSessionDescription(answer, "answer"))
        await wait_for(lambda: control.readyState == "open")
        route=session.selected_route()
        assert route["localAddress"]=="127.0.0.1" and route["localPort"]==port and route["remoteAddress"]=="127.0.0.1" and route["protocol"]=="udp",route
        print("nominated:",route,flush=True)
        await wait_for(lambda: tracks)
        frame = await asyncio.wait_for(tracks[0].recv(), 4)
        assert frame.width == 896 and frame.height == 512
        assert frame.to_ndarray(format="rgb24").std() > 10
        async def drain_video():
            while True:
                await tracks[0].recv()
        drain = asyncio.create_task(drain_video())
        cmd("ping")
        await wait_for(lambda: any(r.get("microphone") == "off" for r in replies))
        assert sink.opens == 0
        cmd("microphone", enabled=True)
        await wait_for(lambda: sink.count >= 5 and any(r.get("microphone") == "receiving" for r in replies))
        cmd("microphone", enabled=False)
        await wait_for(lambda: sink.closes == 1)
        was = sink.count
        await asyncio.sleep(.25)
        assert sink.count == was
        cmd("microphone", enabled=True)
        await wait_for(lambda: sink.count > was + 3 and sink.opens == 2)
        cmd("keys", keys=["ControlLeft", "KeyC"])
        cmd("pointer", x=.25, y=.75)
        cmd("button", button="right",down=True)
        cmd("pointerDelta", dx=14, dy=-9)
        cmd("pointerDelta", dx=-512, dy=512)
        cmd("pointerDelta", dx=0, dy=0)
        cmd("key",code="KeyW",down=True)
        cmd("wheel",delta=-1)
        cmd('text', text='桌面输入测试🙂\n下一行')
        cmd("pointer",x=-1,y=2)
        cmd("pointerDelta", dx=513, dy=0)
        cmd("pointerDelta", dx=1.5, dy=0)
        cmd("pointerDelta", dx=True, dy=0)
        cmd("keys",keys=["command"])
        await wait_for(lambda: len([r for r in replies if r['type']=='error'])>=5)
        assert device.events == [('key','ControlLeft',True),('key','KeyC',True),('key','KeyC',False),
                                 ('key','ControlLeft',False),('pointer',.25,.75),('button','right',True),
                                 ('pointerDelta',14,-9),('pointerDelta',-512,512),
                                 ('key','KeyW',True),('wheel',-1),('text','桌面输入测试🙂\n下一行')],device.events
        sender = next(s for s in session.pc.getSenders() if s.kind=="video")
        async def counter():
            stats = await sender.getStats()
            return next(s.bytesSent for s in stats.values() if s.type=="outbound-rtp")
        async def measure(mode):
            cmd("bitrate",kbps=mode)
            await wait_for(lambda: session._encoder.codec and session._encoder.codec.bit_rate==1000*mode)
            await asyncio.sleep(1.3)
            start, start_time = await counter(), time.monotonic()
            await asyncio.sleep(5.0)
            wire = round(8*(await counter() - start)/(time.monotonic()-start_time)/1000)
            print("target, codec, measured RTP payload kbps:", mode, session._encoder.codec.bit_rate//1000, wire, flush=True)
            return wire
        low = await measure(500)
        high = await measure(3000)
        assert high > low * 1.8 and 150 <= low <= 1500 and 1000 <= high <= 6500,(low,high)
        for rate in (3456, 3490):
            cmd('bitrate', kbps=rate)
            await wait_for(lambda: session._encoder.codec and session._encoder.codec.bit_rate==1000*rate)
            cmd('ping')
            await wait_for(lambda: any(r.get('bitrateKbps') == rate and r.get('encoderKbps') == rate
                                       and r.get('textInput') is True and r.get('relativePointer') is True for r in replies))
        cmd("bitrate",kbps=0)
        await wait_for(lambda: session._encoder.mode==0)
        assert modes == [500,3000,3456,3490,0],modes
        # On the actual peer verify live feedback within the codec's 10% band.
        def auto_applied():
            codec=session._encoder.codec
            return (codec and codec.bit_rate!=3490000 and
                    abs(session._encoder.estimate-codec.bit_rate)<=codec.bit_rate*.1)
        await wait_for(auto_applied,3)
        control.close()
        await asyncio.wait_for(session.closed.wait(),5)
        assert ("button","right",False) in device.events and ("key","KeyW",False) in device.events
        assert sink.closes == 2
        print("OK: VP8 decoded, selected NIC/fixed UDP port, auto REMB, consented audio on/off, key validation and disconnect releases")
        drain.cancel()
        await asyncio.gather(drain,return_exceptions=True)
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as s:
            s.bind(("127.0.0.1",port))
        # Exercise locally generated explicit mapping without sending packets to that address.
        mapped=DirectSession(bind_ip="127.0.0.1", media_port=port,public_ip="9.9.9.9",public_udp_port=49200,
                             input_device=FakeInput(),video_source=Motion())
        try:
            manual=await mapped.answer(offer)
            assert f"9.9.9.9 49200 typ srflx raddr 127.0.0.1 rport {port}" in manual,manual
        finally:
            await mapped.close()
        await verify_auto_rate()
        await verify_h264_session()
    finally:
        await session.close()
        await phone.close()


async def verify_h264_session():
    port = free_port()
    device = FakeInput()
    session = DirectSession(bind_ip="127.0.0.1", media_port=port, video_source=Motion(), input_device=device)
    phone = RTCPeerConnection(RTCConfiguration(iceServers=[], bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
    vt = phone.addTransceiver("video", direction="recvonly")
    caps = RTCRtpReceiver.getCapabilities("video").codecs
    h264_caps = [c for c in caps if c.mimeType.lower() == "video/h264"]
    vp8_caps = [c for c in caps if c.mimeType.lower() == "video/vp8"]
    rtx_caps = [c for c in caps if c.mimeType.lower() == "video/rtx"]
    vt.setCodecPreferences(h264_caps + vp8_caps + rtx_caps)
    control = phone.createDataChannel("control")
    replies = []
    control.on("message", lambda raw: replies.append(json.loads(raw)))
    tracks = []
    phone.on("track", tracks.append)
    bind_gatherer(phone.sctp.transport.transport.iceGatherer, "127.0.0.1", 0, None, None)
    drain = None
    try:
        await phone.setLocalDescription(await phone.createOffer())
        answer = await session.answer(phone.localDescription.sdp)
        assert "H264/90000" in answer and "VP8/90000" not in answer, answer
        await phone.setRemoteDescription(RTCSessionDescription(answer, "answer"))
        await wait_for(lambda: control.readyState == "open")
        await wait_for(lambda: tracks)
        frame = await asyncio.wait_for(tracks[0].recv(), 5)
        assert frame.width == 896 and frame.height == 512, (frame.width, frame.height)
        assert frame.to_ndarray(format="rgb24").std() > 10
        async def drain_video():
            while True:
                await tracks[0].recv()
        drain = asyncio.create_task(drain_video())
        control.send(json.dumps({"type": "ping"}))
        await wait_for(lambda: any(r.get("videoCodec") == "h264" for r in replies))
        status = next(r for r in replies if r.get("videoCodec") == "h264")
        sender = next(s for s in session.pc.getSenders() if s.kind == "video")
        async def counter():
            stats = await sender.getStats()
            return next(s.bytesSent for s in stats.values() if s.type == "outbound-rtp")
        async def measure(mode):
            control.send(json.dumps({"type": "bitrate", "kbps": mode}))
            await wait_for(lambda: session._encoder.codec and session._encoder.codec.bit_rate == 1000 * mode)
            await asyncio.sleep(1.0)
            start, start_time = await counter(), time.monotonic()
            await asyncio.sleep(3.5)
            return round(8 * (await counter() - start) / (time.monotonic() - start_time) / 1000)
        low = await measure(500)
        high = await measure(3000)
        print("H.264 encoder, 500k wire, 3000k wire:", status.get("videoEncoder"), low, high, flush=True)
        assert high > low * 1.8 and 150 <= low <= 1500 and 1000 <= high <= 5000, (low, high)
        print("OK: H.264 hardware/low-latency WebRTC roundtrip & bitrate verified", flush=True)
    finally:
        if drain is not None:
            drain.cancel()
            await asyncio.gather(drain, return_exceptions=True)
        await session.close()
        await phone.close()


if __name__ == "__main__":
    asyncio.run(main())
