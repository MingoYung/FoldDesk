"""Both real loopback transports. Synthetic screen and keyboard; no OS desktop or external route."""
import asyncio, json, sys, time, tempfile
from fractions import Fraction
from pathlib import Path
import aiohttp
import av
import numpy as np
from aiohttp import web
from aiortc import RTCSessionDescription, VideoStreamTrack
from aiortc.mediastreams import MediaStreamError
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'host'))
from direct_media import DirectSession
from direct_identity import HostIdentity
from native_stream import NativeTurboSession, HEADER_SIZE
from test_direct_media import FakeInput, wait_for, free_port
from session_recovery import phone
from standby import Standby

class Screen(VideoStreamTrack):
    def __init__(self):
        super().__init__()
        self.n=0
        self.start=time.monotonic()
    def make(self):
        self.n+=1
        mat=np.full((144,256,3),self.n%170+50,np.uint8)
        mat[32:64,16:128]=[230,230,230]
        return av.VideoFrame.from_ndarray(mat,format='rgb24')
    async def recv(self):
        await asyncio.sleep(0.04)
        frame=self.make()
        frame.pts=int((time.monotonic()-self.start)*90000)
        frame.time_base=Fraction(1,90000)
        return frame
    def acquire_frame(self,timeout_ms,force_return):
        return self.make(), True
    def close(self):
        pass

async def exercise(name,session,send,frames,events,screen,device,seconds):
    async def no_picker(): raise AssertionError('unexpected file action')
    session.outbox.pick=no_picker
    await wait_for(lambda:len(frames)>2 and any(m.get('standbyV')==1 for m in events))
    initial_mode=session._encoder.mode
    await send(type='key',code='KeyA',down=True)
    await wait_for(lambda:len(device.events)>0)
    async def pause(ident,ttl):
        start = int(time.time() * 1000)
        await send(type='standby',id=ident,seconds=ttl)
        await wait_for(lambda:dict(type='standbyAck',id=ident,paused=True) in events,2)
        base = session.standby.display_until_ms - ttl * 1000
        assert start <= base <= int(time.time() * 1000)
    async def resume(ident):
        start=time.perf_counter()
        frame0=len(frames)
        await send(type='resume',id=ident)
        await wait_for(lambda:dict(type='standbyAck',id=ident,paused=False) in events,3)
        assert session.standby.display_until_ms == 0
        await wait_for(lambda:len(frames)>frame0+1,4)
        return round((frames[frame0][0]-start)*1000)
    await pause(1,seconds)
    assert device.events[-1]==('key','KeyA',False),device.events
    deadline=session._expires
    await send(type='key',code='KeyB',down=True)
    await send(type='resume',id=99)
    await send(type='standby',id=2,seconds=1800)
    await send(type='audioRoute',watch=True,output='both')
    await send(type='microphone',enabled=True)
    await send(type='download',op='open')
    await send(type='bitrate',kbps=1050)
    await asyncio.sleep(.38)
    assert not session.outbox.job and session.audio.goals=={'watch':None,'play':None}
    assert session._expires==deadline and session.standby.paused
    assert len(device.events)==2 and session._encoder.mode==initial_mode
    baseline=(screen.n,len(frames),len(events))
    print('READY',name,seconds,'seconds, capture stopped',baseline,flush=True)
    until=time.monotonic()+seconds-.98
    pings=0
    while time.monotonic()<until:
        await send(type='ping',t=pings)
        pings+=1
        await asyncio.sleep(min(12,max(.01,until-time.monotonic())))
        assert (screen.n,len(frames))==baseline[:2],(screen.n,len(frames),baseline)
        assert not session.expired and session._expires==deadline
    extra=events[baseline[2]:]
    assert extra and all(m['type']=='pong' for m in extra),extra[:2]
    print('PASS',name,'no capture or media, only',len(extra),'pong messages in',seconds-1,'s',flush=True)
    first=await resume(1)
    print('PASS',name,'return to same session, first received video ms',first,flush=True)
    for i in range(2,7):
        await pause(i,20)
        await asyncio.sleep(.16)
        await resume(i)
    await send(type='key',code='KeyC',down=True)
    await wait_for(lambda:device.events[-1]==('key','KeyC',True))
    await pause(7,1)
    for _ in range(4):
        await asyncio.sleep(.18)
        await send(type='ping')
    await wait_for(lambda:session.closed.is_set(),4)
    print('PASS',name,'5 additional pause/resume cycles, input restored, expiry closes even with heartbeats',flush=True)

async def rtc(seconds):
    fake,screen=FakeInput(),Screen()
    host=DirectSession(bind_ip='127.0.0.1',media_port=free_port(),video_source=screen,input_device=fake)
    pc,channel,offer=await phone()
    events,frames=[],[]
    channel.on('message',lambda raw:events.append(json.loads(raw)))
    async def receive():
        try:
            track=pc.getTransceivers()[0].receiver.track
            while True:
                frame=await track.recv()
                frames.append((time.perf_counter(),frame.key_frame))
        except MediaStreamError: pass
    async def send(**fields): channel.send(json.dumps(fields))
    task=None
    try:
        answer=await host.answer(offer['sdp'])
        await pc.setRemoteDescription(RTCSessionDescription(answer,'answer'))
        task=asyncio.create_task(receive())
        await exercise('WebRTC',host,send,frames,events,screen,fake,seconds)
    finally:
        if task:task.cancel()
        await pc.close()
        await host.close()

async def turbo(seconds):
    with tempfile.TemporaryDirectory(prefix='standby22-') as folder:
        identity=HostIdentity(Path(folder))
        fake,screen=FakeInput(),Screen()
        session=NativeTurboSession(bind_ip='127.0.0.1',capture_factory=lambda:screen,input_device=fake)
        app=web.Application()
        app.router.add_get('/stream',session.serve_websocket)
        runner=web.AppRunner(app,access_log=None)
        await runner.setup()
        await web.TCPSite(runner,'127.0.0.1',0,ssl_context=identity.ssl_context()).start()
        url=f'wss://127.0.0.1:{runner.addresses[0][1]}/stream'
        pin=aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))
        events,frames=[],[]
        task=None
        try:
            async with aiohttp.ClientSession(trust_env=False) as http:
                async with http.ws_connect(url,ssl=pin) as ws:
                    async def send(**fields):await ws.send_json(fields)
                    async def receive():
                        decoder=av.CodecContext.create('h264','r')
                        async for msg in ws:
                            if msg.type==aiohttp.WSMsgType.TEXT:events.append(json.loads(msg.data))
                            elif msg.type==aiohttp.WSMsgType.BINARY:
                                assert msg.data[0]==1
                                for img in decoder.decode(av.Packet(msg.data[HEADER_SIZE:])):
                                    frames.append((time.perf_counter(),img.key_frame))
                    task=asyncio.create_task(receive())
                    await exercise('WSS',session,send,frames,events,screen,fake,seconds)
                    assert sum(int(k) for _,k in frames)>=7
        finally:
            if task:task.cancel()
            await session.close()
            await runner.cleanup()
            identity.close()

async def main():
    for value in [False,True,None,1.5,-1,0,'10',1801]:
        g=Standby()
        try:g.command(dict(type='standby',id=1,seconds=value))
        except ValueError:pass
        else:raise AssertionError(value)
        assert not g.paused and not g.display_until_ms
    seconds=300 if '--full' in sys.argv else 3
    await asyncio.gather(rtc(seconds),turbo(seconds))
if __name__=='__main__':asyncio.run(main())
