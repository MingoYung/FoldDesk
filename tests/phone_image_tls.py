"""Run with a Windows JDK bin path. Local credentials exist only for this temporary simulated session."""
import asyncio
import hashlib
from pathlib import Path
import struct
import sys
import tempfile
from types import SimpleNamespace
import zlib
from aiohttp.test_utils import TestServer

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'host'))
from direct_host import Service
from direct_identity import HostIdentity
from phone_image import PhoneImages,save_picture


async def check(jdk):
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)
        compile_job=await asyncio.create_subprocess_exec(str(jdk/'javac.exe'),'-encoding','UTF-8',
            '--release','8','-d',tmp,str(ROOT/'tests/PhoneImageWire.java'),
            str(ROOT/'android-live/src/cn/folddesk/live/PinnedHttps.java'))
        assert await compile_job.wait()==0
        identity=HostIdentity(p/'test-desktop')
        token=identity.pair('isolated')
        host=Service(identity,None,notify=lambda *_:None)
        host.session=SimpleNamespace(phase='connected',closed=asyncio.Event())
        results=[]
        def output(session,action,focus,png,dib):
            assert action=='save' and dib is None and focus is None
            assert struct.unpack('>II',png[16:24])==(1200,1000)
            name=save_picture(png,p)
            assert (p/'Fold Desk'/name).read_bytes()==png
            n=struct.unpack('>I',png[33:37])[0]
            data=zlib.decompress(png[41:41+n])
            raw=b''.join(data[i+1:i+3601] for i in range(0,len(data),3601))
            assert raw[0:3]==bytes((17,35,100))
            results.append(hashlib.sha256(raw).hexdigest())
            return {'state':'saved','name':name}
        host.images=PhoneImages(host,output)
        server=TestServer(host.application(),host='127.0.0.1')
        try:
            await server.start_server(ssl=identity.ssl_context())
            proc=await asyncio.create_subprocess_exec(str(jdk/'java.exe'),'-cp',tmp,
                'cn.folddesk.live.PhoneImageWire',stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE)
            reply,_=await asyncio.wait_for(proc.communicate(
                f'https://127.0.0.1:{server.port}\n{identity.fingerprint}\n{token}\n'.encode()),45)
            assert proc.returncode==0 and results==[reply.decode('ascii')]
            print('PASS Java pinned HTTPS to Python, mismatched certificate blocked, 1200 x 1000 PNG stored, all RGB pixels identical')
        finally:
            host.session=None
            await server.close()
            identity.close()


if __name__=='__main__':
    asyncio.run(check(Path(sys.argv[1])))
