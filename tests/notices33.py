"""Synthetic applications only. No host service, phone, API credentials or network."""
import asyncio
import json
import sys
import time
from types import SimpleNamespace

from push29 import Rig, DEVICE, EVENTS, NoticeLane
from standby import StandbyAlerts
from huawei_push import TOKEN_URL, VendorError

before='--before' in sys.argv

async def pull(r, *, limit=8, report=1):
    return await r.hub.handle_http_pull(dict(waitSeconds=0, limit=limit, events=EVENTS,
        androidPush=DEVICE, notificationsEnabled=True, pushReport=report),lambda:None)

async def backlog(mode,n=32):
    r=Rig()
    backlog=[await r.publish('progress','slow-'+str(i)) for i in range(n)]
    needed=await r.publish('ask','check')
    if mode=='standby':
        r.clock+=2
        future=asyncio.get_running_loop().create_future()
        alerts=StandbyAlerts(r.hub,lambda pkt:future.set_result(pkt))
        alerts.start(31,1,20)
        try: items=[(await asyncio.wait_for(future,2))['item']]
        finally: alerts.stop()
    elif mode=='lane':
        owner=SimpleNamespace(status='ready',current=lambda:True,service=SimpleNamespace(notices=r.hub))
        lane=NoticeLane(owner)
        async def packet(op,**kw):
            return await lane.response('phone','fixture',dict(op=op,purpose='status-v1',
                issued=int(time.time()),request='d'*32,**kw))
        hello=await packet('hello')
        response=await packet('poll',proof=hello['proof'],events=EVENTS,androidPush=DEVICE,
                              notificationsEnabled=True,pushReport=1)
        items=response['notices']
        assert 'PRIVATE-' not in json.dumps(response)
        if not before: assert 0<response['pushReport']['ttl']<=86400
    else:
        items=(await pull(r))['notices']
    assert len(r.hub._pending)==n+1
    is_ask=items[0]['id']==needed.notice_id
    assert is_ask!=before,(mode,items[0]['event'])
    if is_ask and mode!='standby':
        assert [i['id'] for i in items[1:]]==[e.notice_id for e in backlog[:7]]
        # When a receipt is lost, retrying the first batch must not starve the rest.
        r.clock+=3
        later=(await pull(r,limit=1))['notices'][0]
        assert later['id']==backlog[7].notice_id,later['event']
        await r.ack(needed)
        assert len(r.hub._pending)==n
    await r.hub.fallback.close()

async def serial():
    r=Rig()
    await pull(r)
    r.release.clear()
    first=await r.publish('done','first')
    await asyncio.wait_for(r.entered.wait(),1)
    slow=[await r.publish('done','d'+str(i)) for i in range(9)]
    await asyncio.sleep(.05)
    important=await r.publish('ask','important')
    other=await r.publish('ask','ackBeforeGrant')
    await r.ack(other)
    await asyncio.sleep(.06)
    r.release.set()
    await r.finish()
    assert len(r.calls)==11 and not other.vendor_attempted
    assert first.vendor_accepted and important.vendor_accepted
    order=[call['message']['android']['notification']['body'] for call in r.calls]
    rank=next(i for i,x in enumerate(order) if '确认' in x)
    assert rank==(10 if before else 1),rank
    assert 'PRIVATE-' not in json.dumps(r.calls)
    assert len(r.hub._pending)==11 and all(i.state=='queued' for i in slow)
    r.clock+=3
    report=(await pull(r)).get('pushReport')
    if before:
        assert not report
    else:
        assert report['result']=='accepted' and report['code']=='80000000' and report['age']==3
        assert set(report)=={'result','code','age','ttl'}
        assert all(not rec.vendor_scheduled and not rec.vendor_inflight for rec in r.hub._pending.values())
        assert 'pushReport' not in await pull(r,report=0)
        r.ident.data['phone']='second'
        rebound=await pull(r)
        assert not rebound['notices'] and 'result' not in rebound['pushReport']
    await r.hub.fallback.close()
    print('vendor ask position',rank+1,'of 11. Direct ACK won during grant, no content sent, vendor acceptance never dequeues')

async def refreshing_report():
    # A direct receipt may arrive while the next access token is being requested.
    # The latest finished result must not acquire a later attempt's timestamp or code.
    for stop in (True, False):
        for http in (200,401):
            r=Rig()
            await pull(r)
            earlier=await r.publish('ask','earlier')
            await r.finish()
            await r.ack(earlier)
            r.clock+=120
            r.entered.clear()
            r.release.clear()
            attempts=[]
            async def post(url, **args):
                if url!=TOKEN_URL:
                    attempts.append(1)
                    if len(attempts)==1:
                        if http==401:
                            raise VendorError(401)
                        return {'code':'80200001'}
                    return {'code':'80300010'}
                return await r.fake_post(url,**args)
            r.hub.fallback.sender.post=post
            rec=await r.publish('ask','refresh')
            await asyncio.wait_for(r.entered.wait(),1)
            during=(await pull(r))['pushReport']
            if stop:
                await r.ack(rec)
            r.release.set()
            await r.finish()
            after=(await pull(r))['pushReport']
            expected=dict(result='accepted',code='80000000',age=120)
            for info in (during,after) if stop else (during,):
                assert {k:info.get(k) for k in expected}==expected,info
            assert len(attempts)==(1 if stop else 2)
            if not stop:
                assert (after['result'],after['code'],after['age'])==('declined','80300010',0)
            await r.hub.fallback.close()
    print('PASS 401 and 80200001 refresh: previous result, code and time remain consistent with and without direct ACK')

async def main():
    for transport in ('direct','lane','standby'):
        await backlog(transport)
        print('OLD deferred' if before else 'PASS priority',transport,'32 progress events before a question')
    await serial()
    if not before: await refreshing_report()
    if '--stress' in sys.argv:
        for n in range(240):
            await backlog(['direct','lane'][n%2],16+n%32)
        print('PASS 240 direct/paired-signal backlogs, fresh before retries, all reminders retained without ACK')

if __name__=='__main__':asyncio.run(main())
