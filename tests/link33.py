"""Only a synthetic screen on loopback. Verify repair on real RTC without depending on decoder flags."""
import asyncio
import json
import sys
import time
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'host'))
from standby22 import Screen, FakeInput, DirectSession, RTCSessionDescription, phone, free_port, wait_for
from aiortc.mediastreams import MediaStreamError
from aiortc.codecs.vpx import VpxPayloadDescriptor

async def one():
    host=DirectSession(bind_ip='127.0.0.1',media_port=free_port(),video_source=Screen(),input_device=FakeInput())
    pc,dc,offer=await phone()
    events,frames=[],[]
    receiver=pc.getTransceivers()[0].receiver
    originals=receiver._handle_rtp_packet
    packet_stamps=[]
    keys=set()
    async def inspect_packet(packet,arrival_time_ms):
        # aiortc's VP8 decoder outputs fresh YUV frames without AV_FRAME_FLAG_KEY.
        # Check *received* VP8 frame tags and match timestamps to decoded pictures.
        if packet.payload:
            part,data=VpxPayloadDescriptor.parse(packet.payload)
            if part.partition_start and part.partition_id==0 and data:
                packet_stamps.append(packet.timestamp)
                if data[0]&1==0 and data[3:6]==bytes.fromhex('9d012a'):
                    keys.add((packet.timestamp-packet_stamps[0])&0xffffffff)
        await originals(packet,arrival_time_ms)
    receiver._handle_rtp_packet=inspect_packet
    dc.on('message',lambda value:events.append(json.loads(value)))
    async def receive():
        try:
            while True:
                f=await receiver.track.recv()
                frames.append(f.pts)
        except MediaStreamError:pass
    task=None
    try:
        answer=await host.answer(offer['sdp'])
        await pc.setRemoteDescription(RTCSessionDescription(answer,'answer'))
        task=asyncio.create_task(receive())
        await wait_for(lambda:len(frames)>6 and any(e.get('repairV')==1 for e in events),4)
        assert keys.intersection(frames), (keys,frames)
        baseline=keys.copy()
        request=json.dumps(dict(type='keyframe'))
        sent=time.perf_counter()
        for _ in range(8):dc.send(request)
        await wait_for(lambda:(keys-baseline).intersection(frames),3)
        delta=time.perf_counter()-sent
        assert host.phase=='connected' and not host.closed.is_set()
        after=host._refresh_after
        await asyncio.sleep(.25)
        assert after==host._refresh_after and not [e for e in events if e['type']=='error']
        assert len(keys-baseline)==1 and after>time.monotonic()
        dc.send(json.dumps(dict(type='standby',id=1,seconds=20)))
        await wait_for(lambda:host.standby.paused,2)
        await asyncio.sleep(.18)
        old=host._expires
        for _ in range(5):dc.send(request)
        await asyncio.sleep(.28)
        assert host._expires==old and host._refresh_after==after
        dc.send(json.dumps(dict(type='resume',id=1)))
        await wait_for(lambda:not host.standby.paused,2)
        at=len(frames)
        await wait_for(lambda:len(frames)>at+1,3)
        return round(delta,2)
    finally:
        if task:
            task.cancel()
            await asyncio.gather(task,return_exceptions=True)
        await pc.close()
        await host.close()

async def main():
    count=40 if '--stress' in sys.argv else 3
    times=[await one() for _ in range(count)]
    print("RTP VP8 keyframes received and decoded after request, maximum (s)",max(times))
    print('PASS',count,'real loopback WebRTC sessions, decoder refresh, burst bound, no refresh or renewal in standby, same peer resumes')

if __name__=='__main__':asyncio.run(main())
