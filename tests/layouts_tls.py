"""Exercise the production TLS client, host and Windows user protection on a local, disposable pairing."""
import asyncio
import json
from pathlib import Path
import ssl
import sys
import tempfile
from types import SimpleNamespace
from aiohttp import ClientSession
from aiohttp.test_utils import TestServer

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'host'))
from direct_host import Service
from direct_identity import HostIdentity
from layout_backups import LayoutBackups


async def test(jdk):
    with tempfile.TemporaryDirectory() as tmp:
        p=Path(tmp)
        job=await asyncio.create_subprocess_exec(str(jdk/'javac.exe'),'-encoding','UTF-8','--release','8','-d',tmp,
            str(root/'tests/LayoutWire.java'),str(root/'android-live/src/cn/folddesk/live/PinnedHttps.java'))
        assert await job.wait()==0
        identity=HostIdentity(p/'desktop')
        token=identity.pair('temporary')
        service=Service(identity,None,notify=lambda *_:None)
        active=SimpleNamespace(phase='connected',closed=asyncio.Event())
        service.session=active
        doc=dict(version=1,id='01'*16,name='外屏办公',keys=[
             dict(label='手机传图',keys=['PhoneImage'],position=dict(x=.72,y=.85),opacity=0,size=84),
             dict(label='录屏',keys=['DesktopRecord'],position=dict(x=.42,y=.85),opacity=.8,size=84),
             dict(label='复制',keys=['ControlLeft','KeyC'])],
             time=1799999999999,portrait=dict(x=.38,y=.62),landscape=dict(x=1,y=0),dock=None)
        put={'op':'put','doc':doc}
        get={'op':'get','id':doc['id']}
        ls={'op':'list'}
        server=TestServer(service.application(),host='127.0.0.1')
        try:
            await server.start_server(ssl=identity.ssl_context())
            url='https://127.0.0.1:'+str(server.port)
            job=await asyncio.create_subprocess_exec(str(jdk/'java.exe'),'-cp',tmp,'cn.folddesk.live.LayoutWire',
                        stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE)
            lines=[url,identity.fingerprint,token,json.dumps(put),json.dumps(get)]
            wire,_=await asyncio.wait_for(job.communicate(('\n'.join(lines)+'\n').encode()),30)
            assert job.returncode==0 and json.loads(wire)=={'doc':doc}
            saved=service.layouts.path.read_bytes()
            assert b'PhoneImage' not in saved and b'DesktopRecord' not in saved and doc['name'].encode() not in saved
            service.layouts=LayoutBackups(service)
            import aiohttp
            pin=aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint.replace(':','')))
            async with ClientSession(trust_env=False) as client:
                async def post(msg,expected=200,auth=None,**headers):
                    headers['Authorization']='Bearer '+(auth if auth is not None else token)
                    async with client.post(url+'/layouts',ssl=pin,headers=headers,json=msg) as reply:
                        assert reply.status==expected,(expected,reply.status)
                        if reply.status==200: return await reply.json()
                assert (await post(ls))['items'][0]['count']==3
                assert (await post(put))['saved']==doc['id']
                await post(ls,401,auth='')
                await post(ls,403,Origin='https://example.invalid')
                active.phase='connecting'
                await post(get,409)
                active.phase='connected'
                for bad in [dict(doc,keys=[{'label':'x','keys':['DesktopRecord','KeyA']}]),
                            dict(doc,keys=[{'label':'x','keys':['PhoneImage','KeyA']}]),
                            dict(doc,keys=doc['keys']*41),dict(doc,portrait=dict(x=1.01,y=0)),
                            dict(doc,extra='unrecognized'),dict(doc,name=''),dict(doc,id='bad')]:
                    await post(dict(op='put',doc=bad),400)
                await post(dict(op='put',doc=dict(doc,name='不同')),409)
                assert service.layouts.path.read_bytes()==saved
                identity.update_fields({'phone':'','deviceName':''})
                old=token
                token=identity.pair('re-paired')
                await post(get,401,auth=old)
                assert (await post(get))['doc']==doc
                service.layouts.path.write_bytes(b'incomplete')
                await post(put,503)
                assert service.layouts.path.read_bytes()==b'incomplete'
                service.layouts.path.write_bytes(saved)
                await post(dict(op='delete',id=doc['id']))
                assert not (await post(ls))['items']
                await post(get,410)
                print('PASS pinned Java + Windows HTTPS, DPAPI, list, duplicate, guards, bad input, replacement phone, damaged recovery, delete')
        finally:
            service.session=None
            await server.close()
            identity.close()


if __name__=='__main__':
    asyncio.run(test(Path(sys.argv[1])))
