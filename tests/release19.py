"""Synthetic, in-memory only. No user files, endpoint credentials or shell commands."""
import asyncio, base64, hashlib, io, json, os, secrets, sys, time
from pathlib import Path
from types import SimpleNamespace
sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'host'))
from discovery import Discovery, attach_sdp, PROOF, BUSY_SDP
from direct_host import Service
from harness_notice import HarnessNoticeHub
from phone_receive import Outbox, CHUNK, WINDOW, LIMIT
from notice_lane import NoticeLane
from microphone import VirtualCableSink, _AudioBuffer


async def notices(handover=False):
    identity = SimpleNamespace(data={'phone':secrets.token_hex(32)},fingerprint=secrets.token_hex(32))
    hub=HarnessNoticeHub(identity,enable_ipc=False)
    service=SimpleNamespace(identity=identity,notices=hub)
    host=Discovery(service,None,lambda: (_ for _ in ()).throw(AssertionError('media started')))
    host.status='ready'
    phone='fdp-'+secrets.token_hex(16)
    call='fdn-'+secrets.token_hex(16)
    def invite(**fields):
        content=dict(request=secrets.token_hex(16),issued=int(time.time()),purpose='status-v1',sdp=BUSY_SDP)
        content.update(fields)
        nonce=os.urandom(12)
        sealed=nonce+host.channel.phone_key.encrypt(nonce,json.dumps(content).encode(),host.channel.context(phone,call,'offer'))
        sdp=attach_sdp(BUSY_SDP,base64.b64encode(sealed).decode())
        return dict(type='OFFER',src=phone,payload=dict(connectionId=call,type='media',sdp=dict(type='offer',sdp=sdp)))
    def read(packet):
        assert packet and packet['dst']==phone
        raw=base64.b64decode(packet['payload']['sdp']['sdp'].split(PROOF)[1].splitlines()[0])
        return json.loads(host.channel.host_key.decrypt(raw[:12],raw[12:],host.channel.context(phone,call,'answer')))
    hello=invite(op='hello')
    answer=read(await host.message(hello))
    assert not await host.message(hello)
    assert not await host.message(invite(op='poll',proof='bad',events=['ask']))
    assert not await host.message(invite(op='poll',proof=answer['proof'],events=['ask'],issued=0))
    poll=invite(op='poll',proof=answer['proof'],events=['ask','done'])
    pending=asyncio.create_task(host.message(poll))
    await asyncio.sleep(.03)
    assert not pending.done()
    for event in ('progress','ask'):
        await hub._handle_publish(dict(event=event,source="Codex",title='private-title',body='private-body',
            taskId="private-task",stage='private-stage',waitSeconds=0))
    batch=read(await asyncio.wait_for(pending,2))
    assert 'private' not in json.dumps(batch) and len(batch['notices'])==1
    item=batch['notices'][0]
    assert item['event']=='ask' and item['source']=='Codex'
    assert not await host.message(poll)
    ack=invite(op='ack',ackIds=[item['id']],proof=batch['proof'])
    assert read(await host.message(ack))['proof'] and not hub._pending
    assert not await host.message(ack)
    assert host.owned_session is None
    if handover:
        # A connected phone has a long poll pending just before switching networks.
        call='fdn-'+secrets.token_hex(16)
        first=read(await host.message(invite(op='hello')))
        old=asyncio.create_task(host.message(invite(op='poll',proof=first['proof'],events=['ask'])))
        await asyncio.sleep(.04)
        assert not old.done()
        started=time.monotonic()
        call='fdn-'+secrets.token_hex(16)
        fresh=read(await host.message(invite(op='hello')))
        assert not await asyncio.wait_for(old,1.5)
        request=invite(op='poll',proof=fresh['proof'],events=['ask'],labels=1)
        pending=asyncio.create_task(host.message(request))
        await asyncio.sleep(.02)
        await hub._handle_publish(dict(event='ask',source='Codex',title='private-title',body='private-body',
            taskId='fd-'+'f'*32,sessionRef='00000000-0000-4000-8000-000000000023',waitSeconds=0))
        batch=read(await asyncio.wait_for(pending,1.5))
        item,=batch['notices']
        assert item['sessionTitle']=='后台通知与切网验收' and len(item['sessionCode'])==8
        assert set(item)=={'id','source','event','createdAtMs','expiresAtMs','sessionTitle','sessionCode'}
        ack=invite(op='ack',ackIds=[item['id']],proof=batch['proof'])
        assert read(await host.message(ack))['proof'] and not hub._pending and host.owned_session is None
        print('PASS handover during 16-second poll, labeled encrypted alert and ACK with no desktop, ms',round((time.monotonic()-started)*1000))
    identity.data['phone']=''
    assert not await host.message(invite(op='hello'))
    print('PASS encrypted status poll, restricted fields, wait without desktop, ask filter, ack, replay, expiry, revocation')


async def files(size, mode='ok'):
    payload=os.urandom(size)
    stream=io.BytesIO(payload)
    async def picker():return stream,'演示 01.bin',LIMIT+1 if mode=='oversize' else size
    delivered=bytearray()
    events=[]
    def send(p):
        events.append(p['op'])
        if p['op']=='part':
            assert p['at']==len(delivered) and len(json.dumps(p))<=8192
            delivered.extend(base64.b64decode(p['data'],validate=True))
        if p['op']=='offer' or p.get('wait'):
            box.command(dict(op='next',id=p['id'],at=len(delivered)+(1 if mode=='wrong' else 0)))
        if p['op']=='end':
            assert p['sha']==hashlib.sha256(delivered).hexdigest()
    box=Outbox(send,picker)
    box.command(dict(op='open'))
    task=box.job
    box.command(dict(op='open'))
    assert task is box.job
    await asyncio.wait_for(task,2)
    assert stream.closed
    if mode=='ok':
        assert delivered==payload and events[-1]=='end'
    else:
        assert not delivered and events[-1]=='error'
    await box.close()


async def main():
    await notices()
    for size in (0,1,CHUNK,CHUNK*WINDOW-1,CHUNK*WINDOW,CHUNK*WINDOW+1,1024*1024+25):
        await files(size)
    for mode in ('oversize','wrong'):
        await files(1,mode)
    waiting=io.BytesIO(b'synthetic')
    async def picker():return waiting,'x',9
    events=[]
    box=Outbox(lambda p:events.append(p),picker)
    box.command({'op':'open','path':'ignored'})
    await asyncio.sleep(.02)
    box.command(dict(op='next',id='bad',at=0))
    await asyncio.sleep(.01)
    await box.close()
    assert waiting.closed and [p['op'] for p in events]==['choosing','offer']
    print('PASS files 0 to 1MiB+, Unicode names, window boundaries, oversize, bad offset, no consent, cancel')
    s=SimpleNamespace(session=SimpleNamespace(switch_ticket='a'*32))
    async def stop(session):
        assert session is s.session and session.switch_ticket is None
        s.session=SimpleNamespace(switch_ticket='b'*32)
    s.stop_session=stop
    for ticket in (None,{},True,0,'', 'bad','错'*32,'c'*32):
        await Service.retire_for_switch(s,ticket)
        assert s.session.switch_ticket=='a'*32
    await Service.retire_for_switch(s,'a'*32)
    await Service.retire_for_switch(s,'a'*32)
    assert s.session.switch_ticket=='b'*32
    print('PASS only live-session proof replaces old session once')
    sink=object.__new__(VirtualCableSink)
    sink._sample=(0.,0)
    ring=_AudioBuffer(4096)
    out=bytearray(320)
    sink._render(ring,out)
    assert sink.meter()==0
    ring.push(b'\x00\x10'*160)
    sink._render(ring,out)
    assert sink.meter()==50
    sink._sample=(time.monotonic()-2,50)
    assert sink.meter()==-1
    print('PASS audio callback confirms silence, audible signal, no recent output')

if __name__=='__main__':asyncio.run(main())
