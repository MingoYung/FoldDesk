"""Isolated two-way synthetic audio. Never starts a real helper, speaker or microphone."""
import asyncio
import json
import os
import sys
from pathlib import Path

if __name__ == "__main__" and len(sys.argv) == 2:
    # Match the local binary pipe, including the heartbeat and failure/EOF semantics.
    import threading
    import time
    flag = sys.argv[1]
    if flag not in ('--watch', '--both', '--phone', '--missing'):
        raise SystemExit(1)
    if flag == '--missing':
        raise SystemExit(3)
    def read():
        while sys.stdin.buffer.read(1) == b'\1':
            pass
        os._exit(0)
    threading.Thread(target=read, daemon=True).start()
    out = sys.stdout.buffer
    if flag != '--watch':
        out.write(b'\1')
    for n in range(400):
        out.write(bytes([int(4 <= n < 23)]) if flag == '--watch' else b'\x18\x04\x23\xf0' * 240)
        out.flush()
        time.sleep(.02)
    raise SystemExit(4)

from test_direct_media import (FakeAudio, FakeInput, Motion, wait_for, free_port, DirectSession,
                               RTCPeerConnection, RTCBundlePolicy, RTCConfiguration, RTCSessionDescription,
                               bind_gatherer, AudioStreamTrack)
from native_stream import NativeTurboSession
from desktop_audio import AudioRouter, PcmTrack
from aiortc.mediastreams import MediaStreamError


async def mock(mode):
    return await asyncio.create_subprocess_exec(sys.executable, '-B', __file__, '--' + mode,
                  stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)


class Socket:
    closed = False
    def __init__(self):
        self.packets = []
    async def send_bytes(self, data):
        self.packets.append(data)
    async def send_str(self, msg):
        pass
    async def close(self):
        self.closed = True


async def turbo():
    sink = FakeAudio()
    host = NativeTurboSession(bind_ip='127.0.0.1', audio_sink=sink, input_device=FakeInput())
    host.audio._launch = mock
    host._ws = ws = Socket()
    packet = b'\2' + b'\x10\0'*320
    async def route(watch, output):
        await host._handle_control(json.dumps(dict(type='audioRoute', watch=watch, output=output)))
    try:
        host.audio.receive(packet)
        assert not host.audio.work and sink.opens == 0
        for invalid in (dict(watch=1, output='pc'),dict(watch=True,output='bad')):
            try:
                host.audio.change(invalid)
                raise AssertionError('invalid routing request succeeded')
            except ValueError:
                pass
        await route(True, 'both')
        await wait_for(lambda: host.audio.demand and len(ws.packets) >= 1)
        assert host._status_payload()['micWatch'] == 'watching'
        assert sink.opens == 0
        await host._handle_control('{"type":"microphone","enabled":true}')
        for p in (packet[1:], packet+b'\0', b'\1'+packet[1:]):
            host.audio.receive(p)
        await asyncio.sleep(.05)
        assert sink.count == 0
        host.audio.receive(packet)
        await wait_for(lambda: sink.count == 1)
        assert host._status_payload()['microphone']=='receiving'
        await wait_for(lambda: not host.audio.demand)
        await host._handle_control('{"type":"microphone","enabled":false}')
        await wait_for(lambda: sink.closes == 1)
        assert all(x==b'\2'+b'\x18\x04\x23\xf0'*240 for x in ws.packets)
        await route(False, 'phone')
        await wait_for(lambda: host.audio.mode == 'phone')
        for mode in ['pc', 'phone', 'both', 'phone', 'pc', 'both']:
            await route(False, mode)
        await wait_for(lambda: host.audio.mode=='both')
        await route(False, 'pc')
        await wait_for(lambda: not host.audio.work)
        count = len(ws.packets)
        await asyncio.sleep(.15)
        assert len(ws.packets) == count
        host.audio._launch = lambda mode: mock('missing')
        await route(True,'both')
        await wait_for(lambda: host.audio.error and host.audio.watch=='error')
        assert host.audio.mode=='pc' and not host.audio.demand
        host.audio._launch = mock
        await route(True,'phone')
        await wait_for(lambda: host.audio.mode=='phone' and host.audio.demand)
    finally:
        await asyncio.wait_for(host.close(),5)
    assert not host.audio.work and ws.closed
    print('PASS turbo mic gating, invalid packets, both directions, fast switching, failed helper, disconnect')


async def rtc():
    sink = FakeAudio()
    host = DirectSession(bind_ip='127.0.0.1', media_port=free_port(), video_source=Motion(),
                         input_device=FakeInput(), audio_sink=sink)
    host.audio._launch = mock
    phone = RTCPeerConnection(RTCConfiguration(iceServers=[],bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
    phone.addTransceiver(AudioStreamTrack(), direction='sendrecv')
    phone.addTransceiver('video', direction='recvonly')
    control = phone.createDataChannel('control')
    tracks = {}
    phone.on('track',lambda track: tracks.update({track.kind:track}))
    bind_gatherer(phone.sctp.transport.transport.iceGatherer,'127.0.0.1',0,None,None)
    try:
        await phone.setLocalDescription(await phone.createOffer())
        answer = await host.answer(phone.localDescription.sdp)
        await phone.setRemoteDescription(RTCSessionDescription(answer,'answer'))
        await wait_for(lambda: control.readyState=='open')
        assert not host.audio.work and not sink.count
        control.send('{"type":"audioRoute","watch":true,"output":"both"}')
        control.send('{"type":"microphone","enabled":true}')
        await wait_for(lambda: sink.count>4 and host.audio.mode=='both')
        frame = await asyncio.wait_for(tracks['audio'].recv(), 5)
        assert frame.sample_rate==48000 and frame.samples==960
        assert (await asyncio.wait_for(tracks['video'].recv(), 4)).width>0
        control.send('{"type":"audioRoute","watch":false,"output":"pc"}')
        control.send('{"type":"microphone","enabled":false}')
        await wait_for(lambda: sink.closes==1 and not host.audio.work)
    finally:
        await asyncio.gather(host.close(),phone.close())
    print('PASS WebRTC loopback with two simultaneous Opus tracks, video and data, then silence')


async def main():
    q=PcmTrack(16000)
    for i in range(10):
        q.put(bytes([i])*640)
    a=await q.recv()
    assert a.samples==320 and a.sample_rate==16000 and bytes(a.planes[0])[0]==6
    q.stop()
    try:
        await q.recv()
        raise AssertionError()
    except MediaStreamError:
        pass
    await turbo()
    await rtc()


if __name__=='__main__':
    asyncio.run(main())
