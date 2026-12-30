"""Authenticated local HTTP path with fake session. Never writes the real clipboard or sends desktop input."""
import asyncio
import hashlib
import os
from pathlib import Path
import struct
import sys
import tempfile
import zlib
from types import SimpleNamespace
from unittest.mock import patch
from aiohttp import web
from aiohttp.test_utils import TestServer, TestClient
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'host'))
import phone_image as images
from direct_host import Service
from direct_identity import HostIdentity


async def main():
    with tempfile.TemporaryDirectory() as tmp:
        identity=HostIdentity(Path(tmp))
        service=Service(identity,None,notify=lambda *_:None)
        token=identity.pair('test')
        session=lambda: SimpleNamespace(phase='connected',closed=asyncio.Event())
        outputs=[]
        def receive(*args):
            outputs.append(args)
            return {'state':'copied'}
        service.images=images.PhoneImages(service,receive,lambda:42)
        cli=TestClient(TestServer(service.application(),host='127.0.0.1'))
        await cli.start_server()
        try:
            raw=bytes([255,0,0, 0,255,0, 0,0,255, 255,255,255, 1,2,3, 4,5,6])
            auth={'Authorization':'Bearer '+token}
            async def begin(raw=raw,action='copy',headers=auth,w=3,h=2,status=200,extra=None):
                service.images.last=-10
                compressed=zlib.compress(raw)
                meta={'width':w,'height':h,'action':action,'bytes':len(compressed),
                      'digest':hashlib.sha256(compressed).hexdigest()}
                meta.update(extra or {})
                r=await cli.post('/image/prepare',json=meta,headers=headers)
                assert r.status==status,(r.status,status)
                if status==200:return (await r.json())['ticket'],compressed
                await r.read()
            async def send(pair,status=200,headers=auth):
                ticket,data=pair
                r=await cli.post('/image/upload',data=data,headers=dict(headers,**{'X-FoldDesk-Image':ticket}))
                assert r.status==status,(r.status,status)
                await r.read()
            await begin(headers={},status=401)
            await begin(headers=dict(auth,Origin='https://example.invalid'),status=403)
            await begin(status=409)
            service.session=session()
            await begin(w=0,status=400)
            await begin(w=True,status=400)
            await begin(w=4096,h=4096,status=400)
            await begin(extra={'path':'override'},status=400)
            await begin(action='run',status=400)
            await begin(extra={'bytes':images.MAX_BYTES+1},status=400)
            a=await begin()
            await send(a,401,{})
            await send(('no',a[1]),409)
            await send(a)
            await send(a,409)
            assert len(outputs)==1
            _,_,_,png,dib=outputs.pop()
            assert dib[40:49]==bytes([255,255,255,3,2,1,6,5,4])
            assert dib[52:61]==bytes([0,0,255,0,255,0,255,0,0])
            assert zlib.decompress(png[41:-16])==b'\0'+raw[:9]+b'\0'+raw[9:]
            name=images.save_picture(png,Path(tmp))
            assert name.endswith('.png') and (Path(tmp)/'Fold Desk'/name).read_bytes()==png
            await send(await begin(raw=b'0'*200000),400)
            await send(await begin(extra={'digest':'f'*64}),400)
            stale=await begin()
            service.session=session()
            await send(stale,409)
            stale=await begin()
            service.images.ticket=(stale[0],0,*service.images.ticket[2:])
            await send(stale,409)
            assert not outputs
            await send(await begin(action='paste'))
            assert outputs.pop()[1:3]==('paste',42)
            await send(await begin(raw=os.urandom(512*512*3),w=512,h=512,action='save'))
            assert outputs.pop()[-1] is None
            service.session.closed.set()
            await begin(status=409)
            print('PASS auth, Origin, inactive, dimensions, paths, action, quota, ticket, replay, RGB/DIB/PNG, size, bad zlib length, digest, session switch, expiration, paste, 768 KiB, close')
        finally:
            await cli.close()
            identity.close()


def verify_paste():
    delivered=[]
    session=SimpleNamespace(_input=SimpleNamespace(held={},handle=delivered.append))
    fake=SimpleNamespace(GetClipboardSequenceNumber=lambda:7,GetAsyncKeyState=lambda _:0)
    with patch('desktop_access.unlocked',return_value=True), \
         patch.object(images,'clipboard',return_value=7), \
         patch.object(images,'foreground',return_value=12), \
         patch.object(images.ctypes,'WinDLL',return_value=fake):
        def paste(hwnd=12):
            return images.deliver(session,'paste',hwnd,b'',b'')['state']
        assert paste(11)=='copied'
        fake.GetClipboardSequenceNumber=lambda:8
        assert paste()=='copied'
        fake.GetClipboardSequenceNumber=lambda:7
        session._input.held['Shift']=1
        assert paste()=='copied'
        session._input.held.clear()
        assert not delivered
        assert paste()=='pasteRequested'
        assert delivered==[{'type':'keys','keys':['ControlLeft','KeyV']}]
        print('PASS focus change, clipboard race, held modifier and intended Ctrl+V')

if __name__=='__main__':
    asyncio.run(main())
    verify_paste()
