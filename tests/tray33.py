"""Isolated Windows tray/worker handoffs. Never use the interactive profile or real IPC."""
import asyncio
import json
import mmap
import statistics
import time
import uuid
from unittest.mock import patch
from aiohttp import web
from push29 import Rig, DEVICE, EVENTS, PROJECT
from notice_memory import TrayMemory, CAPACITY, SLOT


def owner(scope):
    return mmap.mmap(-1,CAPACITY,tagname='Local\\FoldDesk.Pending.'+scope)


def start(scope,clock=20000,pair='fixture-pair'):
    r=Rig()
    r.clock=clock
    if r.ident.data['phone']!=pair:
        r.ident.data['phone']=pair
        r.hub.on_pair_changed(pair)
    r.hub.memory=TrayMemory(r.hub,scope)
    r.hub.memory.start()
    return r


async def stop(r):
    await r.hub.fallback.close()
    r.hub.memory.close()


async def handoff():
    key=uuid.uuid4().hex
    with owner(key) as raw:
        a=start(key)
        await a.pull()
        one=await a.publish('ask','one')
        accepted=await a.publish('done','accepted')
        old=await a.publish('progress','old')
        await a.finish()
        assert accepted.vendor_accepted
        await a.ack(one)
        epoch=a.hub._epoch
        # A malformed batch must not half-consume the valid entry.
        a.clock+=1
        before=a.hub._last_phone_poll_mono
        try:
            await a.hub.handle_http_ack(dict(ackIds=[accepted.notice_id,'bad'],notificationsEnabled=False))
        except web.HTTPBadRequest: pass
        else: raise AssertionError('invalid ack accepted')
        assert a.hub._last_phone_poll_mono==before and a.hub._phone_notifications_enabled is True
        assert a.hub.fallback.device==DEVICE['token']
        assert accepted.notice_id in a.hub._pending
        assert all(q.encode() not in raw[:] for q in ('PRIVATE-TITLE',DEVICE['token'],PROJECT.secret,
                   'fixture-pair',accepted.notice_id,'PRIVATE-BODY'))
        await stop(a)
        b=start(key,20003)
        assert not b.hub.memory.fault
        assert b.hub._epoch==epoch and b.hub._host_epoch!=a.hub._host_epoch
        h=b.hub._handle_health()
        assert h['recoveredPending']==2 and not h['phoneOnline'] and not h['phoneConfirmed']
        assert 'PRIVATE' not in json.dumps(h)
        rec=await b.publish('done','accepted')
        assert rec.notice_id==accepted.notice_id
        data=await b.pull(events=['done','ask'])
        assert len(data['notices'])==1 and data['notices'][0]['systemNotice']
        assert data['notices'][0]['id']==accepted.notice_id
        await b.finish()
        assert not b.calls and not b.hub._records[old.notice_id].vendor_scheduled
        await stop(b)
        c=start(key,20006)
        assert list(c.hub._pending)==[accepted.notice_id]
        await c.ack(accepted)
        await stop(c)
        d=start(key,20009)
        assert not d.hub._pending and d.hub._epoch==epoch
        two=await d.publish('done','later')
        assert two.seq>old.seq
        await stop(d)
        other=start(key,20012,'second')
        assert not other.hub._pending and other.hub._epoch!=epoch
        await other.publish('ask','new-device')
        other.hub.on_pair_changed('')
        assert not any(raw[:])
        await stop(other)
    print('PASS same tray, owner and epoch, distinct worker, malformed ACK, valid ACK, skipped filter, stable IDs, no cloud replay, revoke')


async def deadline():
    key=uuid.uuid4().hex
    with owner(key):
        a=start(key)
        q=await a.hub._handle_publish(dict(event='ask',title='fixture',waitSeconds=0,ttlSeconds=30))
        n=q['noticeId']
        await stop(a)
        for clock in (20001,20003,20010,20029,20030,20100):
            b=start(key,clock)
            assert not b.hub.memory.fault
            assert (n in b.hub._pending)==(clock<20030)
            await stop(b)
        c=start(key,20102)
        await c.publish('done','next')
        await stop(c)
        with patch('notice_memory.time.time',return_value=time.time()+1900):
            d=start(key,20103)
            assert not d.hub._pending
            await stop(d)
        e=start(key,20104)
        await e.publish('done','last')
        await stop(e)
    # No tray handle: even exactly the same name now opens an empty section.
    with owner(key):
        f=start(key,20110)
        assert not f.hub._pending
        await stop(f)
    print('PASS original deadline across 6 restarts, forward clock, last handle closed drops everything')


async def corruption():
    for mode in ('bit','truncate','length','index','cross','write','old','pair','wall-back'):
        key=uuid.uuid4().hex
        with owner(key) as raw:
            a=start(key)
            await a.publish('ask','a')
            await a.publish('ask','b')
            slot=raw[0]
            active=8+(slot-1)*SLOT
            if mode=='bit':raw[active+10]^=1
            if mode=='index':raw[0]=5
            if mode=='truncate':raw[active:active+4]=(6).to_bytes(4,'little')
            if mode=='length':raw[active:active+4]=bytes([255])*4
            if mode=='old':
                # Simulate worker loss midway through the *inactive* slot.
                off=8+(2-slot)*SLOT
                raw[off:off+71]=b'X'*71
            if mode=='write':
                with patch('direct_identity.protect',side_effect=OSError()):
                    await a.publish('done','third')
                assert a.hub.memory.fault and len(a.hub._pending)==3 and not any(raw[:])
            await stop(a)
            name=uuid.uuid4().hex if mode=='cross' else key
            with owner(name) as target:
                if name!=key:target[:]=raw[:]
                with patch('notice_memory.time.time',return_value=time.time()-(100 if mode=='wall-back' else 0)):
                    b=start(name,20001,'other' if mode=='pair' else 'fixture-pair')
                assert len(b.hub._pending)==(2 if mode=='old' else 0),(mode,len(b.hub._pending),b.hub.memory.fault)
                assert b.hub.memory.fault==(mode in ('bit','truncate','length','index'))
                await stop(b)
    print('PASS 9 partial write, corruption, wrong scope/pair, clock rollback and DPAPI failure cases')


async def pressure():
    key=uuid.uuid4().hex
    with owner(key) as mem:
        a=start(key)
        timings=[]
        for n in range(64):
            before=time.perf_counter()
            response=await a.hub._handle_publish(dict(event='ask',title='🧪'*120,body='🧪'*600,
                taskId='T'*64,stage='🧪'*80,source='🧪'*48,waitSeconds=0,idempotencyKey='x'*90+str(n)))
            assert response['status']=='queued',response['status']
            timings.append((time.perf_counter()-before)*1000)
        assert not a.hub.memory.fault
        assert (await a.hub._handle_publish(dict(event='done',title='full',waitSeconds=0)))['status']=='queue_full'
        assert '🧪'.encode() not in mem[:]
        await stop(a)
        b=start(key,20005)
        assert len(b.hub._pending)==64
        assert all(len(r.body)==600 for r in b.hub._pending.values())
        await stop(b)
        print('PASS full 64-item Unicode queue, ms p50 / p95 / max / sum',
              *[round(t,2) for t in (statistics.median(timings),sorted(timings)[60],max(timings),sum(timings))])


async def mixed():
    """Cross-check queue order, terminal states and monotonic deadlines with an independent model."""
    import random
    rng=random.Random(3331)
    key=uuid.uuid4().hex
    pending={}
    count=0
    pair='fixture-pair'
    clock=20000
    with owner(key):
        for step in range(128):
            clock+=rng.randint(1,8)
            if step in (42,85):
                pair='test-pair-'+str(step)
                pending.clear()
            pending={nid:row for nid,row in pending.items() if row[0]>clock}
            r=start(key,clock,pair)
            h=r.hub
            assert not h.memory.fault and list(h._pending)==list(pending)
            assert h.memory.recovered==len(pending) and not h._phone_online()
            assert not r.calls and not h.fallback.tasks
            for nid,(until,msg) in list(pending.items())[:2]:
                repeated=await h._handle_publish(msg)
                assert repeated['noticeId']==nid and h._pending[nid].expires_mono<=until
            for idx in range(rng.randint(1,6)):
                count+=1
                ttl=rng.choice((30,40,60,120))
                msg=dict(event=rng.choice(EVENTS),title='synthetic',waitSeconds=0,
                         idempotencyKey='unique-'+str(count),ttlSeconds=ttl)
                published=await h._handle_publish(msg)
                assert published['status']=='queued',published['status']
                pending[published['noticeId']]=(clock+ttl,msg)
            keep=EVENTS if step%7 else ['ask','done','fail']
            await h.handle_http_pull(dict(events=keep,waitSeconds=0),lambda:None)
            pending={nid:r0 for nid,r0 in pending.items() if r0[1]['event'] in keep}
            batch=rng.sample(list(pending),min(len(pending),rng.randrange(6)))
            reply=await h.handle_http_ack(dict(ackIds=batch))
            assert reply['confirmed']==batch
            for nid in batch:
                pending.pop(nid)
            assert list(h._pending)==list(pending) and not h.memory.fault
            await stop(r)
    print('PASS 128 modeled handoffs,',count,'unique publications, duplicate requests, filters, ACKs, TTL and two pair changes')


async def main():
    await handoff()
    await deadline()
    await corruption()
    await pressure()
    await mixed()


if __name__=='__main__': asyncio.run(main())
