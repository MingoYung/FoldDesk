"""Host-only crash/restart/receipt test. All identities and notifications are synthetic."""
import argparse
import asyncio
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

import aiohttp

ROOT=Path(__file__).resolve().parents[1]


async def exercise(args):
    with socket.socket() as s:
        s.bind(('127.0.0.1',0))
        port=s.getsockname()[1]
    with tempfile.TemporaryDirectory(prefix='fd-tray-test-') as temp:
        async def start():
            return await asyncio.create_subprocess_exec(str(args.tray.resolve()),str(args.worker.resolve()),temp,
                str(port),str(ROOT/'host/direct_host.py'),stdin=-1,stdout=-1,stderr=-1,
                creationflags=subprocess.CREATE_NO_WINDOW)
        async def cmd(text):
            tray.stdin.write((text+'\n').encode())
            await tray.stdin.drain()
        async def receive(kind,**expected):
            async with asyncio.timeout(40):
                while line:=await tray.stdout.readline():
                    item=json.loads(line)
                    if item['kind']==kind and all(item.get(k)==v for k,v in expected.items()):return item
                raise RuntimeError('test tray ended unexpectedly')
        async def ipc(*params):
            proc=await asyncio.create_subprocess_exec(str(args.cli.resolve()),params[0],'--state-dir',temp,*params[1:],
                stdin=subprocess.DEVNULL, stdout=-1,stderr=-1,creationflags=subprocess.CREATE_NO_WINDOW)
            raw,_=await proc.communicate()
            return json.loads(raw)
        async def publish(label):
            item=await ipc('send','--event','ask','--title','TEST-ONLY '+label,'--ttl','300',
                           '--idempotency-key','tray.'+label,'--no-wait')
            assert item.get('queued'),item.get('status')
            return item['noticeId']
        async def begin(paired=True):
            await cmd('start')
            await receive('state',status='ready',paired=paired)
            h=await ipc('health')
            assert h['paired']==paired and not h['noticeBufferFault']
            assert not h['phoneOnline'] and h['lastDeliveryAgeSeconds'] is None
            return h
        async def end(force):
            await cmd('drop-fixture' if force else 'stop')
            await receive('closed')
        async def close():
            tray.stdin.close()
            await asyncio.wait_for(tray.wait(),25)
            assert tray.returncode==0
        url=f'https://127.0.0.1:{port}'
        tray=await start()
        try:
            initial=await begin(False)
            assert initial['workerReason']=='tray_start'
            await cmd('qr')
            invite=await receive('invite')
            pin=aiohttp.Fingerprint(bytes.fromhex(invite['fingerprint']))
            async with aiohttp.ClientSession(trust_env=False) as client:
                async with client.post(url+'/pair',json=dict(code=invite['code'],deviceName='Tray fixture'),ssl=pin) as r:
                    assert r.status==200
                    headers={'Authorization':'Bearer '+(await r.json())['token']}
                await receive('state',paired=True)
                async def post(op,**body):
                    async with client.post(url+'/notice/'+op,headers=headers,ssl=pin,json=body) as r:
                        assert r.status==200,r.status
                        return await r.json()
                first=await publish('one')
                second=await publish('two')
                a=await post('pull',waitSeconds=0,limit=2,notificationsEnabled=True)
                assert [x['id'] for x in a['notices']]==[first,second]
                await post('ack',ackIds=[first],notificationsEnabled=True)
                await end(True)
                b=await begin()
                assert b['workerReason']=='worker_exit' and b['previousWorkerExit'] is not None
                assert b['recoveredPending']==b['pendingCount']==1 and b['hostEpoch']!=initial['hostEpoch']
                assert second==await publish('two')
                data=await post('pull',waitSeconds=3,notificationsEnabled=True)
                assert data['epoch']==a['epoch'] and [x['id'] for x in data['notices']]==[second]
                await post('ack',ackIds=[second],notificationsEnabled=True)
                await end(True)
                c=await begin()
                assert c['recoveredPending']==c['pendingCount']==0
                print('PASS real worker loss before and after ACK. Current user mapping, CLI, HTTPS, no duplicate.')
                third=await publish('three')
                await end(False)
                d=await begin()
                assert d['recoveredPending']==d['pendingCount']==1 and d['workerReason']=='address_changed'
                assert d['previousWorkerExit'] is None
                await cmd('pause')
                await receive('state',status='paused')
                await cmd('resume')
                await receive('state',status='ready')
                assert [x['id'] for x in (await post('pull',waitSeconds=0))['notices']]==[third]
                await cmd('revoke')
                await receive('state',paired=False)
                await end(True)
                e=await begin(False)
                assert e['pendingCount']==e['recoveredPending']==0
                async with client.post(url+'/notice/pull',headers=headers,ssl=pin,json=dict(waitSeconds=0)) as r:
                    assert r.status==401
                await cmd('qr')
                invite2=await receive('invite')
                async with client.post(url+'/pair',json=dict(code=invite2['code'],deviceName='Other fixture'),ssl=pin) as r:
                    assert r.status==200
                await receive('state',paired=True)
                assert not (await ipc('health'))['pendingCount']
                await publish('not-after-full-exit')
                await end(False)
                await close()
                tray=await start()
                f=await begin()
                assert f['recoveredPending']==f['pendingCount']==0
                await end(False)
                print('PASS orderly replacement, pause, revoke, old phone rejected, new pair and new tray isolated')
        finally:
            if tray.returncode is None:await close()
        assert not [p for p in Path(temp).rglob('*') if p.is_file() and b'TEST-ONLY' in p.read_bytes()]
        print('PASS no test notice plaintext in worker state')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('tray',type=Path)
    parser.add_argument('cli',type=Path)
    parser.add_argument('--worker',type=Path,default=Path(sys.executable))
    asyncio.run(exercise(parser.parse_args()))
