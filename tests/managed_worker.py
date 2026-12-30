"""Exercise the packaged desktop worker with a private loopback identity. Run from ordinary Windows PowerShell."""
import argparse
import asyncio
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import aiohttp


async def verify(exe):
    with socket.socket() as local:
        local.bind(('127.0.0.1',0))
        port=local.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix='fold-desk-worker-') as state:
        async def start(*flags):
            return await asyncio.create_subprocess_exec(str(exe),'--desktop','--listen','127.0.0.1',
                '--port',str(port),'--state-dir',state,*flags,stdin=-1,stdout=-1,stderr=-1,
                creationflags=subprocess.CREATE_NO_WINDOW)

        async def receive(kind, **match):
            async with asyncio.timeout(40):
                while row:=await proc.stdout.readline():
                    if row.startswith(b'{'):
                        result=json.loads(row)
                        if result.get('kind')==kind and all(result.get(k)==v for k,v in match.items()):
                            return result
                raise RuntimeError('Worker stopped. Run this test in a non-administrative, medium-integrity user session.')

        async def command(text):
            proc.stdin.write((text+'\n').encode())
            await proc.stdin.drain()

        async def stop():
            if proc.returncode is None:
                await command('quit')
                proc.stdin.close()
                await asyncio.wait_for(proc.wait(),20)
            assert proc.returncode==0

        proc=await start()
        origin=f'https://127.0.0.1:{port}'
        try:
            await receive('state',status='ready',paired=False)
            await command('qr')
            first=await receive('invite')
            await command('clear')
            await command('qr')
            second=await receive('invite')
            assert first['code']!=second['code'] and first['fingerprint']==second['fingerprint']
            pin=aiohttp.Fingerprint(bytes.fromhex(second['fingerprint']))
            async with aiohttp.ClientSession(trust_env=False) as http:
                async with http.post(origin+'/pair',json={'code':first['code']},ssl=pin) as r:
                    assert r.status==403
                async with http.post(origin+'/pair',json={'code':second['code'],'deviceName':'Test phone'},ssl=pin) as r:
                    assert r.status==200
                    token=(await r.json())['token']
                await receive('state',paired=True,deviceName='Test phone')
                await stop()
                proc=await start('--paused')
                await receive('state',status='paused',paired=True,deviceName='Test phone')
                with socket.socket() as client:
                    assert client.connect_ex(('127.0.0.1',port))!=0
                await command('resume')
                await receive('state',status='ready')
                headers={'Authorization':'Bearer '+token}
                async with http.post(origin+'/layouts',json={'op':'list'},headers=headers,ssl=pin) as r:
                    assert r.status==409, 'layouts require an active session'
                async with http.post(origin+'/close',json={'id':'none'},headers=headers,ssl=pin) as r:
                    assert r.status==200
                await command('revoke')
                await receive('state',paired=False,deviceName='')
                async with http.post(origin+'/layouts',json={'op':'list'},headers=headers,ssl=pin) as r:
                    assert r.status==401, 'revoked phone cannot read backups'
                async with http.post(origin+'/close',json={'id':'none'},headers=headers,ssl=pin) as r:
                    assert r.status==401
        finally:
            await stop()
    print('PASS managed worker: invitation lifecycle, signed-in user permissions, pinned TLS, restart with pairing, pause/resume, and revocation')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('host_exe',type=Path)
    asyncio.run(verify(parser.parse_args().host_exe.resolve(strict=True)))

