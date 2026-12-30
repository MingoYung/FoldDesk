"""Repeat real WSS opens/closes while retaining ended objects. Synthetic desktop only."""
import asyncio, gc, sys, tempfile, threading
from pathlib import Path
from unittest.mock import patch
import aiohttp
from aiohttp import web
if '--baseline' in sys.argv:
    sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'r0624'/'FoldDesk'/'tests'))
from standby22 import Screen, FakeInput, HostIdentity, NativeTurboSession, DirectSession, free_port
import native_stream, direct_media
from standby import StandbyAlerts
from types import SimpleNamespace

GPU='--gpu' in sys.argv
backend=('h264_nvenc',True) if GPU else ('libx264',False)

async def wss(index,identity):
    screen=Screen()
    s=NativeTurboSession(bind_ip='127.0.0.1',capture_factory=lambda:screen,input_device=FakeInput())
    s.standby.alerts=StandbyAlerts(SimpleNamespace(_pair_hash=''),s._send_json)
    runner=None
    try:
        app=web.Application()
        app.router.add_get('/stream',s.serve_websocket)
        runner=web.AppRunner(app,access_log=None)
        await runner.setup()
        await web.TCPSite(runner,'127.0.0.1',0,ssl_context=identity.ssl_context()).start()
        url=f'wss://127.0.0.1:{runner.addresses[0][1]}/stream'
        pin=aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))
        async with aiohttp.ClientSession(trust_env=False) as http:
            async with http.ws_connect(url,ssl=pin) as ws:
                packet=await ws.receive(timeout=6)
                while packet.type==aiohttp.WSMsgType.TEXT:
                    packet=await ws.receive(timeout=6)
                assert packet.type==aiohttp.WSMsgType.BINARY,packet.type
                assert s._encoder.codec is not None and s._encoder.backend_name==backend[0],s._encoder.backend_name
                if index%3==1:
                    await ws.send_json(dict(type='standby',id=1,seconds=300))
                    while True:
                        msg=await ws.receive(timeout=4)
                        if msg.type==aiohttp.WSMsgType.TEXT and msg.json().get("type")=="standbyAck":break
                        assert msg.type in (aiohttp.WSMsgType.TEXT,aiohttp.WSMsgType.BINARY)
                    assert s.standby.paused
                if index%3==2:
                    await ws.send_json(dict(type='disconnect'))
                else:await ws.close()
    finally:
        await asyncio.gather(s.close(),s.close())
        if runner:await runner.cleanup()
    assert s.closed.is_set() and not s._worker_thread.is_alive()
    return s

async def rtc(use_h264):
    screen=Screen()
    s=DirectSession(bind_ip='127.0.0.1',media_port=free_port(),video_source=screen,input_device=FakeInput())
    if use_h264:s._encoder=direct_media.HardwareH264Encoder(1500,backend=backend)
    await asyncio.to_thread(s._encoder.encode,await screen.recv(),True)
    assert s._encoder.codec is not None
    if use_h264:assert s._encoder.backend_name==backend[0]
    await s.close()
    return s

async def racing_worker():
    encoder=direct_media.HardwareH264Encoder(2000,backend=('libx264',False))
    started=threading.Event()
    proceed=threading.Event()
    original=encoder._encode_desktop
    def working(*args,**kwargs):
        started.set()
        assert proceed.wait(3)
        return original(*args,**kwargs)
    encoder._encode_desktop=working
    frame=await Screen().recv()
    task=asyncio.create_task(asyncio.to_thread(encoder.encode,frame,True))
    assert await asyncio.to_thread(started.wait,2)
    encoder.retire()
    proceed.set()
    await task
    assert encoder.codec is None and encoder.encode(frame,True)==([],0)
    print('PASS closing during an in-flight encode cannot reopen a retired encoder')

async def main():
    gc.collect()
    gc.disable()
    held=[]
    with tempfile.TemporaryDirectory() as folder,patch.object(native_stream,'_probe_h264_backend',return_value=backend):
        identity=HostIdentity(Path(folder))
        try:
            for k in range(12):
                held.append(await wss(k,identity))
                if '--baseline' not in sys.argv:
                    assert held[-1]._encoder.codec is None and held[-1]._video_queue.empty()
            for k in range(4):
                held.append(await rtc(k%2==0))
            leaked=[s for s in held if s._encoder.codec is not None]
            print('backend',backend[0], 'retained contexts after 12 WSS and 4 WebRTC session closures:',len(leaked),flush=True)
            if '--baseline' in sys.argv:
                assert len(leaked)>0
            else:
                assert not leaked
                await racing_worker()
        finally:identity.close()
    gc.enable()
if __name__=='__main__':asyncio.run(main())
