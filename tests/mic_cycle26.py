"""Isolated synthetic audio lifetimes. No Windows capture, playback or preference changes."""
import asyncio,sys
from pathlib import Path
from aiortc.mediastreams import MediaStreamError
BASE='--baseline' in sys.argv
root=Path(__file__).resolve().parents[1]
if BASE: root=root.parents[1]/'r0625'/'FoldDesk'
sys.path[:0]=[str(root/'host'),str(root/'tests')]
from desktop_audio import AudioRouter,PcmTrack
from direct_media import DirectSession
from standby22 import FakeInput, Screen, free_port

async def wait(cond):
    async with asyncio.timeout(2):
        while not cond():await asyncio.sleep(.001)

class Sink:
    def __init__(self):
        self.active=0
        self.fail=False
        self.got=[]
    async def consume(self,track):
        self.active+=1
        assert self.active==1
        try:
            if self.fail:
                self.fail=False
                raise RuntimeError('synthetic transient device loss')
            while True:
                frame=await track.recv()
                self.got.append(int.from_bytes(bytes(frame.planes[0])[:2],'little'))
        except MediaStreamError:return
        finally:self.active-=1

async def exercise(rtc,loops):
    kind='RTC' if rtc else 'WSS'
    sink=Sink()
    if rtc:
        h=DirectSession(bind_ip='127.0.0.1',media_port=free_port(),video_source=Screen(),input_device=FakeInput(),audio_sink=sink)
        t=PcmTrack(16000)
        h._track(t)
        gate=h._microphone
        state=lambda:h._audio_status if BASE else h.audio.mic_state
        put=t.put
    else:
        h=AudioRouter(sink,lambda:None)
        gate=h.enable
        state=lambda:h.mic_state
        put=lambda pcm:h.receive(b'\x02'+pcm)
    try:
        async def segment(n):
            gate(True)
            await wait(lambda:sink.active==1)
            put(n.to_bytes(2,'little')*320)
            await wait(lambda:sink.got and sink.got[-1]==n)
            assert state()=='receiving'
            gate(False)
            await wait(lambda:sink.active==0)
            assert state()=='off'
        await segment(1)
        sink.fail=True
        gate(True)
        await wait(lambda:state()=='error')
        gate(False)
        await asyncio.sleep(.02)
        print(kind,'after first segment + failed reopen + disarm:',state(),flush=True)
        if BASE:
            assert state()=='error'
            return
        assert state()=='off'
        for n in range(2,loops+2):
            if n%31==0:
                sink.fail=True
                gate(True)
                await wait(lambda:state()=='error')
                gate(False)
                assert state()=='off'
            await segment(n)
        assert sink.got==list(range(1,loops+2))
        for i in range(100):
            gate(True)
            gate(False)
        await segment(30000)
        print('PASS',kind,loops,'dictation cycles, tagged PCM in order, transient failures, 100 rapid cancels')
    finally:
        await asyncio.wait_for(h.close(),4)
        assert not sink.active

async def main():
    await asyncio.gather(*(exercise(rtc,1000 if '--stress' in sys.argv else 60) for rtc in (False,True)))
if __name__=='__main__':asyncio.run(main())
